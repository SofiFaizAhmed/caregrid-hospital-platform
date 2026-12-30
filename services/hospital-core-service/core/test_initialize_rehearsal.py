"""Fictional accounts in the local test database only."""
import io
import os
import secrets
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings

from .management.commands.initialize_rehearsal import Command


@override_settings(HOSTED=True, HOSTED_PORTFOLIO=True, DEBUG=False,
                   PREVIEW_KEY=secrets.token_urlsafe(32))
class RehearsalSetupTests(TestCase):
    def test_normal_databases_are_refused(self):
        with self.assertRaises(CommandError):
            call_command('initialize_rehearsal')

    def test_only_two_accounts_enabled_without_logging_secrets(self):
        nurse, admin = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        output = io.StringIO()
        command = Command(stdout=output)
        with patch.dict(os.environ, CAREGRID_NURSE_PASSWORD=nurse, CAREGRID_CITY_PASSWORD=admin):
            command.initialize_accounts()
        users = get_user_model().objects
        self.assertEqual(sum(u.has_usable_password() for u in users.all()), 2)
        self.assertTrue(users.get(username='nurse_sample-hosp-csn-001').check_password(nurse))
        self.assertTrue(users.get(username='admin_chhatrapati-sambhajinagar-mh').check_password(admin))
        for secret in (nurse, admin):
            self.assertNotIn(secret, output.getvalue())

    def test_reused_key_refused_before_seed(self):
        with patch.dict(os.environ, CAREGRID_NURSE_PASSWORD=secrets.token_urlsafe(32),
                        CAREGRID_CITY_PASSWORD=settings.PREVIEW_KEY):
            with self.assertRaises(CommandError):
                Command().initialize_accounts()
        self.assertFalse(get_user_model().objects.exists())
