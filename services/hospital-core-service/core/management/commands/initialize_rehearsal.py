"""Initialize or extend the dedicated private rehearsal without resetting stored data."""
import os

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction

from core.models import Hospital
from .seed_hosted_portfolio import extend_catalogue


class Command(BaseCommand):
    help = 'Set up a new private rehearsal once. Never reset or replace stored data.'

    def handle(self, *args, **options):
        if (settings.ROOT_URLCONF != 'config.preview' or not settings.HOSTED_PORTFOLIO
                or not settings.HOSTED or settings.DEBUG
                or connection.settings_dict['NAME'] != 'caregrid_rehearsal'):
            raise CommandError('Use the dedicated private rehearsal database only.')
        with transaction.atomic():
            # Serialize simultaneous first starts. PostgreSQL releases this lock at commit.
            with connection.cursor() as cursor:
                cursor.execute('SELECT pg_advisory_xact_lock(762910041)')
            tables = set(connection.introspection.table_names())
            if tables:
                if ('django_migrations' in tables and Hospital._meta.db_table in tables
                        and Hospital.objects.filter(code='sample-hosp-csn-001').exists()):
                    added = extend_catalogue()
                    self.stdout.write(f'Preserved existing rehearsal data. Added {added} practice sites.')
                    return
                raise CommandError('The database is not an empty or initialized rehearsal.')

            call_command('migrate', interactive=False, verbosity=0)
            self.initialize_accounts()

    def initialize_accounts(self):
        staff = os.environ.get('CAREGRID_NURSE_PASSWORD', '')
        manager = os.environ.get('CAREGRID_CITY_PASSWORD', '')
        if (any(len(p) < 24 or len(set(p)) < 10 for p in (staff, manager))
                or len({staff, manager, settings.SECRET_KEY, settings.PREVIEW_KEY}) != 4):
            raise CommandError('Set distinct random rehearsal credentials before the first start.')
        call_command('seed_hosted_portfolio', stdout=self.stdout)
        users = get_user_model().objects
        for username, password in [('nurse_sample-hosp-csn-001', staff),
                                   ('admin_chhatrapati-sambhajinagar-mh', manager)]:
            account = users.get(username=username)
            account.set_password(password)
            account.save(update_fields=['password'])
        self.stdout.write('Initialized the assigned rehearsal nurse and city manager.')
