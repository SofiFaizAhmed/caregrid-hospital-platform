"""Run a loopback-only portfolio with disposable data. Never connect to a configured database."""
import argparse
import getpass
import io
import json
import logging
import os
from pathlib import Path
import secrets
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading
from wsgiref.simple_server import make_server, WSGIRequestHandler, WSGIServer

ROOT = Path(__file__).resolve().parents[1]
FRONT = ROOT / 'frontend-command-center'
API = ROOT / 'services/hospital-core-service'
LOCAL = 'http://127.0.0.1'
FRONT_PORT, API_PORT = 5186, 8016


def catalogue():
    source = """
    import { practiceCities, getPracticeRows } from './src/utils/practice.js'
    console.log(JSON.stringify(practiceCities.map(c => ({
      id: c.cityId, name: c.backendName, short: c.shortId,
      sites: getPracticeRows([c], null, []).map(r => ({...r.site, area: r.area}))
    }))))
    """
    return json.loads(subprocess.check_output(
        ['node', '--input-type=module', '-e', source], cwd=FRONT))


def populate():
    from django.contrib.auth import get_user_model
    from django.db import transaction
    from core.models import Bed, Hospital, OpdQueue, PublicUserProfile, StaffProfile, Ward

    passwords = {}

    def account(username):
        passwords[username] = secrets.token_urlsafe(22)
        return get_user_model().objects.create_user(username=username, password=passwords[username])

    with transaction.atomic():
        for city in catalogue():
            StaffProfile.objects.create(user=account('admin_' + city['short']),
                                        role='CITY_AUTHORITY', managed_city_id=city['id'])
            for i, site in enumerate(city['sites']):
                code = site['id']
                facility = Hospital.objects.create(
                    name=site['name'], code=code, area=site['area'], city_id=city['id'],
                    city=city['name'], distance_km=0, emergency_phone='',
                    practice_opd_desks=1, practice_vehicles=2, avg_opd_wait_mins=12 + (7 * i % 30))
                for role, label in [('TRIAGE_NURSE', 'nurse'), ('DOCTOR', 'doctor')]:
                    StaffProfile.objects.create(user=account(label + '_' + code),
                                                role=role, hospital=facility)
                OpdQueue.objects.create(hospital=facility, code='GEN-OPD', name='General Medicine OPD')
                # Synthetic inventory only. Unavailable beds start in cleaning with no patient.
                for kind, free, total in [('ICU', 4 + i % 4, 10), ('HDU', 5 - i % 3, 10),
                                          ('GENERAL', 18 + i % 6, 40)]:
                    ward = Ward.objects.create(hospital=facility, name=kind.title() + ' ward', ward_type=kind)
                    Bed.objects.bulk_create([
                        Bed(ward=ward, bed_number=f'{kind}-{n:03}',
                            status='AVAILABLE' if n <= free else 'CLEANING')
                        for n in range(1, total + 1)
                    ])
        PublicUserProfile.objects.create(user=account('visitor'),
                                         saved_city='Chhatrapati Sambhajinagar (Aurangabad), Maharashtra')
    return passwords


def install_practice_login(passwords):
    """Only the disposable launcher registers this route. Never ship it in the API image."""
    from django.urls import path
    from rest_framework.exceptions import PermissionDenied
    from rest_framework.parsers import JSONParser
    from config.urls import urlpatterns
    from core.views import CareGridTokenObtainPairView

    class PracticeLogin(CareGridTokenObtainPairView):
        parser_classes = [JSONParser]

        def get_serializer(self, *args, **kwargs):
            request = self.request
            if (request.META.get('REMOTE_ADDR') != '127.0.0.1'
                    or request.get_host() != f'127.0.0.1:{API_PORT}'
                    or request.headers.get('Origin') != f'{LOCAL}:{FRONT_PORT}'):
                raise PermissionDenied()
            body = kwargs.get('data')
            if not isinstance(body, dict) or set(body) != {'username'}:
                raise PermissionDenied()
            name = body['username']
            if not isinstance(name, str) or name not in passwords:
                raise PermissionDenied()
            # Reuse normal password validation, account status, role lookup, audit and throttling.
            kwargs['data'] = {'username': name, 'password': passwords[name]}
            return super().get_serializer(*args, **kwargs)

    urlpatterns.insert(0, path('api/core/practice/sign-in', PracticeLogin.as_view()))


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


class LocalServer(socketserver.ThreadingMixIn, WSGIServer):
    daemon_threads = True


def run(path, *, password_helper=False):
    if any(os.environ.get(key) for key in ('RENDER', 'RENDER_EXTERNAL_HOSTNAME', 'CAREGRID_HOSTED')):
        raise RuntimeError('The disposable launcher only runs on a local workstation.')
    cluster = path / 'postgres'
    os.umask(0o077)
    for key in list(os.environ):
        if key.startswith(('DJANGO_', 'CAREGRID_', 'POSTGRES_', 'VITE_', 'PG')):
            os.environ.pop(key)
    os.environ.update(
        DATABASE_URL='', POSTGRES_DB='practice', POSTGRES_USER=getpass.getuser(),
        POSTGRES_HOST=str(path), POSTGRES_PORT='54986', POSTGRES_PASSWORD='',
        POSTGRES_SSLMODE='disable', DJANGO_SETTINGS_MODULE='config.settings',
        DJANGO_DEBUG='False', DJANGO_SECRET_KEY=secrets.token_urlsafe(52),
        DJANGO_SECURE_SSL_REDIRECT='False', DJANGO_ALLOWED_HOSTS='127.0.0.1',
        CAREGRID_ENABLE_STAFF_INVITATIONS='False', DJANGO_ENABLE_ADMIN='False',
        PYTHON_DOTENV_DISABLED='1',
        DJANGO_EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
        CORS_ALLOWED_ORIGINS=f'{LOCAL}:{FRONT_PORT}',
    )
    sys.path.insert(0, str(API))
    from django.core.wsgi import get_wsgi_application
    from django.core.management import call_command
    from django.db import connection

    def execute(*args):
        subprocess.run(args, check=True, stdout=subprocess.DEVNULL)

    execute('initdb', '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8', '-D', cluster)
    execute('pg_ctl', '-D', cluster, '-l', path / 'postgres.log', '-o',
            f"-c listen_addresses='' -k {path} -p 54986", '-w', 'start')
    try:
        app = get_wsgi_application()
        from django.conf import settings
        settings.LOCAL_PORTFOLIO = True
        logging.disable(logging.CRITICAL)
        execute('createdb', '-h', path, '-p', '54986', 'practice')
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database(), current_setting('data_directory')")
            if cursor.fetchone() != ('practice', str(cluster)):
                raise RuntimeError('Aborting outside disposable database')
        call_command('migrate', interactive=False, verbosity=0, stdout=io.StringIO())
        with make_server('127.0.0.1', API_PORT, app, server_class=LocalServer, handler_class=Quiet) as server:
            passwords = populate()
            install_practice_login(passwords)
            if password_helper:
                # Optional legacy Mac helper. The default keeps passwords in memory only.
                (path / 'accounts.json').write_text(json.dumps(passwords))
            del passwords
            threading.Thread(target=server.serve_forever, daemon=True).start()
            env = {k: v for k, v in os.environ.items() if k in ('PATH', 'HOME', 'LANG', 'TMPDIR')}
            env.update(VITE_LOCAL_PRACTICE='true', VITE_PRACTICE_TRIPS='true', VITE_QUICK_PRACTICE='true',
                       VITE_API_BASE_URL=f'{LOCAL}:{API_PORT}',
                       VITE_ENABLE_STAFF_INVITATIONS='false')
            print(f'Open {LOCAL}:{FRONT_PORT}/hospitals · Ctrl+C discards practice data', flush=True)
            with subprocess.Popen(['node', 'node_modules/vite/bin/vite.js', '--host', '127.0.0.1',
                                   '--port', str(FRONT_PORT), '--strictPort'], env=env, cwd=FRONT) as vite:
                try:
                    vite.wait()
                finally:
                    vite.terminate()
                    server.shutdown()
    finally:
        execute('pg_ctl', '-D', cluster, '-m', 'fast', '-w', 'stop')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--password-helper', action='store_true',
                        help='Allow the Mac clipboard helper to read a temporary private password file.')
    options = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        with tempfile.TemporaryDirectory(prefix='caregrid-private-', dir='/private/tmp') as folder:
            run(Path(folder), password_helper=options.password_helper)
    except KeyboardInterrupt:
        pass
