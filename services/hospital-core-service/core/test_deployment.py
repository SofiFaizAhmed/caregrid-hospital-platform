"""Offline deployment checks. Never open a connection to a hosted service."""
import secrets

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.core.mail import EmailMessage
from django.test import SimpleTestCase, TestCase
from django.urls import Resolver404, resolve
from rest_framework.test import APIClient

from config.mail import DisabledEmailBackend
from config.settings import build_database_config, validate_hosted_settings
from .models import PublicUserProfile


class HostedSettingsTests(SimpleTestCase):
    def test_disabled_mailer_refuses_delivery(self):
        with self.assertRaises(ImproperlyConfigured):
            DisabledEmailBackend().send_messages([EmailMessage('Local check')])

    def test_preview_sign_in_is_absent_from_normal_api(self):
        with self.assertRaises(Resolver404):
            resolve('/api/core/practice/sign-in')

    def test_hosted_defaults_and_overrides(self):
        def database(mode):
            return {'default': build_database_config({
                'DATABASE_URL': f'postgres://sample:{secrets.token_hex(16)}@db.example.org/test?sslmode={mode}'
            })}

        config = dict(
            DEBUG=False, DJANGO_ENABLE_ADMIN=False, CAREGRID_ENABLE_STAFF_INVITATIONS=False,
            SECRET_KEY=secrets.token_urlsafe(56), ALLOWED_HOSTS=['api.example.org'],
            SECURE_SSL_REDIRECT=True, SECURE_HSTS_SECONDS=3600,
            CORS_ALLOWED_ORIGINS=['https://app.example.org'], CSRF_TRUSTED_ORIGINS=[],
            DATABASES=database('verify-full'),
        )
        validate_hosted_settings(config)
        for key, value in [
            ('DEBUG', True), ('DJANGO_ENABLE_ADMIN', True), ('LOCAL_PORTFOLIO', True),
            ('CAREGRID_ENABLE_STAFF_INVITATIONS', True), ('SECRET_KEY', 'x' * 60),
            ('ALLOWED_HOSTS', ['*']), ('ALLOWED_HOSTS', []), ('SECURE_SSL_REDIRECT', False),
            ('SECURE_HSTS_SECONDS', 0), ('CORS_ALLOWED_ORIGINS', ['http://app.example.org']),
            ('CSRF_TRUSTED_ORIGINS', ['https://*.example.org']), ('CORS_ALLOWED_ORIGINS', []),
            ('DATABASES', database('require')), ('DATABASES', database('disable')),
        ]:
            with self.subTest(key=key), self.assertRaises(ImproperlyConfigured):
                validate_hosted_settings({**config, key: value})


class AuthCacheTests(TestCase):
    def test_auth_responses_are_private(self):
        cache.clear()
        self.addCleanup(cache.clear)
        password = secrets.token_urlsafe(24)
        user = get_user_model().objects.create_user(username='localvisitor', password=password)
        PublicUserProfile.objects.create(user=user)
        client = APIClient()
        login = client.post('/api/core/auth/login', {
            'username': user.username, 'password': password,
        }, format='json')
        self.assertEqual(login.status_code, 200)
        refresh = client.post('/api/core/auth/refresh', {'refresh': login.data['refresh']}, format='json')
        profile = client.get('/api/core/auth/me', HTTP_AUTHORIZATION='Bearer ' + login.data['access'])
        for response in (login, refresh, profile):
            self.assertEqual(response.status_code, 200)
            self.assertIn('no-store', response['Cache-Control'])
            self.assertIn('private', response['Cache-Control'])
