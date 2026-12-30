"""Hosted role boundaries using only fictional records in Django's test database."""
import io

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from .models import Hospital, OpdQueue, OpdToken, PracticeTrip, PublicUserProfile, StaffProfile


@override_settings(HOSTED=True, HOSTED_PORTFOLIO=True, DEBUG=False)
class HostedPortfolioTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command('seed_hosted_portfolio', stdout=io.StringIO())

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.api = APIClient()
        self.url = reverse('practice-ambulance')
        self.code = 'sample-hosp-csn-001'
        self.users = get_user_model().objects

    def client_for(self, username):
        client = APIClient()
        client.force_authenticate(user=self.users.get(username=username))
        return client

    def visitor(self, username):
        user = self.users.create_user(username=username)
        PublicUserProfile.objects.create(user=user, saved_city='New Delhi')
        return self.client_for(username)

    def test_setup_is_empty_locked_and_non_destructive(self):
        self.assertEqual(Hospital.objects.count(), 40)
        self.assertEqual(StaffProfile.objects.filter(role='CITY_AUTHORITY').count(), 6)
        self.assertEqual(self.users.count(), 86)
        self.assertTrue(all(not user.has_usable_password() for user in self.users.all()))
        self.assertFalse(OpdToken.objects.exists())
        self.assertFalse(PracticeTrip.objects.exists())
        self.assertEqual(OpdQueue.objects.count(), 40)
        for site in Hospital.objects.all():
            self.assertEqual(site.emergency_phone, '')
            self.assertEqual(StaffProfile.objects.filter(hospital=site).count(), 2)
            self.assertEqual(StaffProfile.objects.filter(managed_city_id=site.city_id).count(), 1)
        with self.assertRaises(CommandError):
            call_command('seed_hosted_portfolio')
        self.assertEqual(self.users.count(), 86)

    def test_authenticated_handoff_and_scoped_capacity(self):
        admin = self.client_for('admin_chhatrapati-sambhajinagar-mh')
        nurse = self.client_for('nurse_' + self.code)
        other = self.client_for('nurse_sample-hosp-csn-002')
        visitor = self.visitor('guest')
        reads = {'hospitalCode': self.code}
        self.assertIn(self.api.get(self.url).status_code, [401, 403])
        self.assertEqual(admin.patch(reverse('city-capacity'), {
            **reads, 'desks': 2, 'previous': 1,
        }, format='json').status_code, 200)
        data = self.api.get(reverse('city-availability')).json()['hospitals']
        self.assertEqual(len(data), 40)
        city = admin.get(reverse('city-capacity')).json()['hospitals']
        self.assertEqual({h['code'] for h in city}, {f'sample-hosp-csn-{n:03}' for n in range(1, 9)})
        site = next(item for item in data if item['id'] == self.code)
        self.assertEqual((site['practiceDesks'], site['avgOpdWaitMins']), (2, 10))
        self.assertEqual(admin.post(self.url, {
            **reads, 'action': 'resize', 'total': 1, 'previous': 2,
        }, format='json').status_code, 200)
        response = visitor.post(self.url, {**reads, 'action': 'request'}, format='json')
        self.assertEqual(response.status_code, 200)
        key = response.json()['trip']['id']
        self.assertIsNone(self.visitor('other').get(self.url).json()['trip'])
        self.assertEqual(other.get(self.url, reads).status_code, 404)
        self.assertNotIn('trips', admin.get(self.url, reads).json())
        for action, state in [('accept', 'ASSIGNED'), ('depart', 'EN_ROUTE'), ('complete', 'COMPLETED')]:
            result = nurse.post(self.url, {**reads, 'action': action, 'tripId': key}, format='json')
            self.assertEqual(result.status_code, 200)
            self.assertEqual(visitor.get(self.url).json()['trip']['state'], state)
        self.assertEqual(admin.get(self.url, reads).json()['available'], 1)

    def test_excludes_other_sites_and_unassigned_observer(self):
        site = Hospital.objects.create(code='outside', name='Outside fixture', city_id='new-delhi',
                                       distance_km=0, practice_opd_desks=1, practice_vehicles=1)
        observer = self.users.create_user(username='observer')
        StaffProfile.objects.create(user=observer, role='CITY_AUTHORITY')
        self.assertEqual(self.client_for('observer').get(reverse('auth-me')).status_code, 403)
        data = self.api.get(reverse('city-availability')).json()['hospitals']
        self.assertNotIn(site.code, [h['id'] for h in data])
        manager = self.client_for('admin_new-delhi')
        self.assertEqual(manager.get(self.url, {'hospitalCode': self.code}).status_code, 404)
        self.assertEqual(manager.get(self.url, {'hospitalCode': site.code}).status_code, 404)
        self.assertEqual(self.visitor('guest').post(self.url, {
            'action': 'request', 'hospitalCode': site.code,
        }, format='json').status_code, 404)

    @override_settings(HOSTED_PORTFOLIO=False, LOCAL_PORTFOLIO=True)
    def test_hosted_cannot_use_the_mac_flag(self):
        self.assertEqual(self.visitor('guest').get(self.url).status_code, 404)
        with self.assertRaises(CommandError):
            call_command('seed_hosted_portfolio')

    def test_write_limit_does_not_block_reads_or_other_visitors(self):
        visitor = self.visitor('guest')
        for _ in range(10):
            key = visitor.post(self.url, {'hospitalCode': self.code, 'action': 'request'},
                               format='json').json()['trip']['id']
            visitor.post(self.url, {'hospitalCode': self.code, 'action': 'cancel', 'tripId': key}, format='json')
        body = {'hospitalCode': self.code, 'action': 'request'}
        self.assertEqual(visitor.post(self.url, body, format='json').status_code, 429)
        self.assertEqual(visitor.get(self.url).status_code, 200)
        self.assertEqual(self.visitor('second').post(self.url, body, format='json').status_code, 200)
