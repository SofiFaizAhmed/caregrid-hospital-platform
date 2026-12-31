"""Hosted role boundaries using only fictional records in Django's test database."""
import io
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from .models import Bed, Hospital, OpdQueue, OpdToken, PracticeTrip, PublicUserProfile, StaffProfile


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
        self.assertEqual((site['practiceDesks'], site['practiceWaiting'], site['avgOpdWaitMins']), (2, 0, 0))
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

    def test_staff_bed_changes_have_independent_saved_timestamps(self):
        nurse = self.client_for('nurse_' + self.code)
        url = reverse('hospital-beds', args=[self.code])
        beds = Bed.objects.filter(ward__hospital__code=self.code)
        beds.update(updated_at=timezone.now() - timedelta(days=1))
        before = nurse.get(url).json()
        self.assertEqual(before, nurse.get(url).json())
        target = next(b for b in before['beds'] if b['status'] == 'AVAILABLE')
        result = nurse.post(reverse('bed-hold', args=[target['id']]), {}, format='json')
        self.assertEqual(result.status_code, 200)
        after = nurse.get(url).json()
        self.assertGreater(after['updatedAt'], before['updatedAt'])
        self.assertEqual(result.json()['updatedAt'], after['updatedAt'])
        changed = [b for b in after['beds'] if b['updatedAt'] != before['updatedAt']]
        self.assertEqual([b['id'] for b in changed], [target['id']])
        self.assertNotIn('heldBy', self.api.get(reverse('city-availability')).json()['hospitals'][0])

    def test_staff_queue_and_city_desks_drive_visitor_estimate(self):
        nurse = self.client_for('nurse_' + self.code)
        admin = self.client_for('admin_chhatrapati-sambhajinagar-mh')
        queue = OpdQueue.objects.get(hospital__code=self.code)
        issue = reverse('queue-tokens', args=[queue.pk])

        def site():
            records = self.api.get(reverse('city-availability')).json()['hospitals']
            return next(item for item in records if item['id'] == self.code)

        def check(waiting, minutes):
            row = site()
            self.assertEqual((row['practiceWaiting'], row['avgOpdWaitMins']), (waiting, minutes))
            self.assertNotIn('patientReference', row)
            self.assertNotIn('trackingCode', row)

        check(0, 0)
        for number in range(2):
            issued = nurse.post(issue, {'patientReference': f'PRACTICE-{number}'}, format='json')
            self.assertEqual(issued.status_code, 201)
            if number == 0:
                OpdToken.objects.filter(queue=queue).update(service_date=timezone.localdate() - timedelta(days=1))
        check(1, 10)
        self.assertEqual(admin.patch(reverse('city-capacity'), {
            'hospitalCode': self.code, 'desks': 3, 'previous': 1,
        }, format='json').status_code, 200)
        check(1, 4)
        self.assertEqual(nurse.post(reverse('queue-call-next', args=[queue.pk])).status_code, 200)
        check(0, 0)
        Hospital.objects.filter(code=self.code).update(public_status_paused=True)
        paused = site()
        self.assertNotIn('practiceWaiting', paused)
        self.assertNotIn('practiceDesks', paused)
        self.assertIsNone(paused['avgOpdWaitMins'])
        self.assertIsNone(paused['lastUpdated'])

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
