"""Local checks against Django's test client with throwaway preview keys."""
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.conf import settings
from django.test import Client, SimpleTestCase, override_settings

from config.preview import ACCESS_SECONDS, COOKIE


@override_settings(
    ROOT_URLCONF='config.preview',
    MIDDLEWARE=[settings.MIDDLEWARE[0], 'config.preview.PrivateAccess', *settings.MIDDLEWARE[1:]],
    PREVIEW_KEY=secrets.token_urlsafe(36),
)
class PrivatePreviewTests(SimpleTestCase):
    def enter(self):
        return self.client.post('/access', {'key': settings.PREVIEW_KEY}, secure=True)

    def test_only_gate_and_liveness_are_open(self):
        self.assertEqual(self.client.get('/ready', secure=True).content, b'')
        for path in ('/', '/login', '/dashboard', '/signup', '/hospitals', '/assets/main.js'):
            response = self.client.get(path, secure=True)
            self.assertEqual(response.status_code, 302)
            self.assertEqual(response.url, '/access')
        for path in ('/api/core/public/cities', '/api/core/practice/ambulance',
                     '/api/core/auth/signup', '/api/core/auth/login', '/api/core/city/capacity'):
            for request in (self.client.get, self.client.post):
                response = request(path, secure=True)
                self.assertEqual(response.status_code, 403)
                self.assertIn('no-store', response.headers['Cache-Control'])

    def test_access_requires_csrf_and_does_not_echo_input(self):
        strict = Client(enforce_csrf_checks=True)
        self.assertEqual(strict.post('/access', {'key': settings.PREVIEW_KEY}, secure=True).status_code, 403)
        invalid = secrets.token_urlsafe(36)
        response = self.client.post('/access', {'key': invalid}, secure=True)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn(invalid.encode(), response.content)
        self.assertNotIn(COOKIE, response.cookies)

    def test_entry_cookie_expires_and_grants_no_role(self):
        response = self.enter()
        self.assertEqual(response.url, '/login')
        cookie = response.cookies[COOKIE]
        self.assertTrue(cookie['secure'] and cookie['httponly'])
        self.assertEqual(cookie['samesite'], 'Lax')
        self.assertNotIn(settings.PREVIEW_KEY, cookie.value)
        status = self.client.get('/api/core/practice/ambulance', secure=True).status_code
        self.assertEqual(status, 401)
        with self.settings(PREVIEW_KEY=secrets.token_urlsafe(36)):
            self.assertEqual(self.client.get('/login', secure=True).url, '/access')
        with patch('django.core.signing.time.time', return_value=4102444800 + ACCESS_SECONDS):
            self.assertEqual(self.client.get('/login', secure=True).url, '/access')

    def test_only_expected_spa_files_are_served(self):
        with TemporaryDirectory() as root, self.settings(PREVIEW_DIST=Path(root)):
            (Path(root) / 'index.html').write_text('private app')
            self.enter()
            response = self.client.get('/home', secure=True)
            self.assertEqual(b''.join(response.streaming_content), b'private app')
            self.assertIn('no-store', response.headers['Cache-Control'])
            for path in ('/api/missing', '/config/settings.py', '/admin/', '/assets/missing.js'):
                self.assertEqual(self.client.get(path, secure=True).status_code, 404)
