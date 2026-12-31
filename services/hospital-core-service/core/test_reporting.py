import io
import secrets
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from .models import AuditEvent, Bed, Hospital
from .reporting import reports_for
from .services import record_audit_event


@override_settings(HOSTED=True, HOSTED_PORTFOLIO=True, DEBUG=False)
class ReportingTests(TestCase):
    code = 'sample-hosp-csn-001'
    other = 'sample-hosp-csn-002'
    manager = 'admin_chhatrapati-sambhajinagar-mh'

    @classmethod
    def setUpTestData(cls):
        call_command('seed_hosted_portfolio', stdout=io.StringIO())
        cls.site = Hospital.objects.get(code=cls.code)

    def setUp(self):
        self.api = APIClient()
        self.nurse = 'nurse_' + self.code
        self.url = reverse('confirm-bed-counts', args=[self.code])
        self.beds = Bed.objects.filter(ward__hospital=self.site)
        self.body = {'versions': {str(b.pk): b.version for b in self.beds}}

    def login(self, name):
        self.api.force_authenticate(get_user_model().objects.get(username=name))

    def public(self):
        rows = APIClient().get(reverse('city-availability')).json()['hospitals']
        return next(r for r in rows if r['id'] == self.code)

    def capacity(self):
        self.login(self.manager)
        rows = self.api.get(reverse('city-capacity')).json()['hospitals']
        return next(r for r in rows if r['code'] == self.code)

    def test_scoped_confirmation_and_reporting_delay(self):
        self.assertIsNone(self.public()['report']['bedAt'])
        self.assertIn(self.api.post(self.url, self.body, format='json').status_code, [401, 403])
        for name in [self.manager, 'doctor_' + self.code, 'nurse_' + self.other]:
            self.login(name)
            self.assertEqual(self.api.post(self.url, self.body, format='json').status_code, 403)
        self.login(self.nurse)
        self.assertEqual(self.api.post(self.url, {'versions': {'id': True}}, format='json').status_code, 400)
        before = self.public()
        self.assertEqual(self.api.post(self.url, self.body, format='json').status_code, 200)
        after = self.public()
        self.assertEqual(after['lastUpdated'], before['lastUpdated'])
        self.assertEqual(after['beds'], before['beds'])
        self.assertEqual(after['report']['bedAction'], 'confirmed')
        self.assertFalse(after['report']['reviewDue'])
        self.assertNotIn(self.nurse, str(after))
        self.assertNotIn('activity', after)
        self.assertEqual(self.capacity()['activity'][0]['by'], self.nurse)
        with patch('core.reporting.timezone.now', return_value=timezone.now() + timedelta(minutes=31)):
            self.assertTrue(reports_for([self.code])[self.code]['reviewDue'])
        Hospital.objects.filter(pk=self.site.pk).update(public_status_paused=True)
        self.assertNotIn('report', self.public())

    def test_change_hints_publish_only_after_commit_and_omit_all_identities(self):
        path = reverse('practice-changes')
        response = self.api.get(path)
        self.assertIn('no-store', response['Cache-Control'])
        before = response.json()
        self.assertEqual(set(before), {'beds', 'queue', 'capacity'})
        self.assertNotIn(self.code, str(before))
        self.login(self.nurse)
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.api.post(self.url, self.body, format='json').status_code, 200)
            self.assertEqual(self.api.get(path).json(), before)
        after = self.api.get(path).json()
        self.assertNotEqual(after['beds'], before['beds'])
        self.assertEqual(after['queue'], before['queue'])
        with self.settings(HOSTED_PORTFOLIO=False):
            self.assertEqual(self.api.get(path).status_code, 404)

    def test_pending_and_concurrent_edits_cannot_be_confirmed(self):
        self.login(self.nurse)
        bed = self.beds.first()
        self.beds.filter(pk=bed.pk).update(status='PENDING_CHECK')
        self.assertEqual(self.api.post(self.url, self.body, format='json').status_code, 409)
        self.beds.filter(pk=bed.pk).update(status='AVAILABLE', version=bed.version+1)
        self.assertEqual(self.api.post(self.url, self.body, format='json').status_code, 409)
        self.assertIsNone(self.public()['report']['bedAt'])

    def test_activity_is_bounded_and_filters_private_events_and_replays(self):
        staff = get_user_model().objects.get(username=self.nurse)
        for action in ['BED_MARKED_READY'] + ['OPD_TOKEN_CALLED'] * 7 + ['ACCESS_DENIED', 'PATIENT_ADMITTED']:
            record_audit_event(actor=staff, profile=staff.staff_profile, hospital=self.site,
                               action=action, outcome='SUCCESS', target_id='sensitive-id',
                               metadata={'displayNumber': 'private-number', 'replayed': action == 'PATIENT_ADMITTED'})
        item = self.capacity()
        self.assertEqual(len(item['activity']), 5)
        self.assertNotIn('sensitive-id', str(item))
        self.assertNotIn('private-number', str(item))
        self.assertTrue(all(e['role'] == 'Nurse' and 'OPD' in e['change'] for e in item['activity']))
        report = self.public()['report']
        self.assertEqual(report['bedAction'], 'updated')
        self.assertIsNotNone(report['queueAt'])

    def test_staff_creation_disable_and_site_boundary(self):
        name = 'team_shift_01'
        stream = io.StringIO()
        password = secrets.token_urlsafe(32)
        with patch('core.management.commands.practice_staff.sys.stdin.isatty', return_value=True), \
                patch('core.management.commands.practice_staff.getpass', return_value=password):
            call_command('practice_staff', 'create', self.code, name, '--role', 'nurse', stdout=stream)
            with self.assertRaises(CommandError):
                call_command('practice_staff', 'create', self.other, name, '--role', 'doctor')
        self.assertNotIn(password, stream.getvalue())
        self.assertEqual(self.capacity()['team'], {'nurses': 1, 'doctors': 0})
        self.login(name)
        self.assertEqual(self.api.get(reverse('hospital-beds', args=[self.other])).status_code, 403)
        self.assertEqual(self.api.get(reverse('hospital-beds', args=[self.code])).status_code, 200)
        for code, account in [(self.other, name), (self.code, self.nurse)]:
            with self.assertRaises(CommandError):
                call_command('practice_staff', 'disable', code, account)
        call_command('practice_staff', 'disable', self.code, name, stdout=stream)
        self.assertFalse(get_user_model().objects.get(username=name).is_active)
        self.assertEqual(self.capacity()['team']['nurses'], 0)
