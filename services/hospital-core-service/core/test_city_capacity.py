from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from .models import AuditEvent, Bed, Hospital, PublicUserProfile, StaffProfile, Ward


class CityCapacityTest(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.manager = get_user_model().objects.create_user(username='city_manager')
        StaffProfile.objects.create(user=self.manager, role='CITY_AUTHORITY', managed_city_id='new-delhi')
        self.client.force_authenticate(self.manager)
        self.wards = []
        for code, city in [('first', 'new-delhi'), ('second', 'new-delhi'), ('third', 'mumbai-mh')]:
            hospital = Hospital.objects.create(code=code, city_id=city, city=city, name=code, distance_km=0)
            self.wards.append(Ward.objects.create(hospital=hospital, name='Intensive care', ward_type='ICU'))

    def add(self, code, index, preview=False):
        url = reverse('ward-add-beds', args=[code, self.wards[index].pk])
        return self.client.post(url, {'quantity': 1, 'dryRun': preview}, format='json',
                                HTTP_IDEMPOTENCY_KEY='test-add')

    def test_scope_and_counts(self):
        self.assertEqual(self.client.get(reverse('auth-me')).json()['managedCityId'], 'new-delhi')
        data = self.client.get(reverse('city-capacity'), {'cityId': 'mumbai-mh'}).json()
        self.assertEqual([h['code'] for h in data['hospitals']], ['first', 'second'])
        self.assertNotIn('beds', data['hospitals'][0])
        self.assertEqual(self.client.get(reverse('hospital-beds', args=['first'])).status_code, 403)
        self.assertEqual(self.add('third', 2).status_code, 403)
        self.assertEqual(self.add('first', 2).status_code, 403)
        self.assertEqual(self.add('first', 1).status_code, 403)
        self.assertEqual(self.add('second', 1, True).status_code, 200)
        self.assertFalse(Bed.objects.exists())
        self.assertEqual(self.add('second', 1).status_code, 201)
        self.assertEqual(self.add('second', 1).status_code, 200)
        self.assertEqual(Bed.objects.get().status, Bed.BedStatus.PENDING_CHECK)
        self.assertEqual(AuditEvent.objects.filter(action='BEDS_ADDED').count(), 1)
        ward = self.client.get(reverse('city-capacity')).json()['hospitals'][1]['wards'][0]
        self.assertEqual((ward['physicalCapacity'], ward['pendingCount'], ward['operationalCapacity']), (1, 1, 0))

    def test_other_users_cannot_allocate_city_capacity(self):
        for name in ['nurse', 'visitor', 'observer']:
            user = get_user_model().objects.create_user(username=name)
            if name == 'visitor':
                PublicUserProfile.objects.create(user=user, saved_city='New Delhi')
            elif name == 'nurse':
                StaffProfile.objects.create(user=user, role='TRIAGE_NURSE', hospital=self.wards[0].hospital)
            else:
                StaffProfile.objects.create(user=user, role='CITY_AUTHORITY')
            self.client.force_authenticate(user)
            self.assertEqual(self.client.get(reverse('city-capacity')).status_code, 403)
            self.assertEqual(self.add('first', 0).status_code, 403)
        self.assertFalse(Bed.objects.exists())

    def test_desk_changes_are_local_scoped_and_checked(self):
        Hospital.objects.update(practice_opd_desks=1, avg_opd_wait_mins=12)
        url = reverse('city-capacity')
        def change(**kwargs):
            body = {'hospitalCode': 'first', 'desks': 2, 'previous': 1, **kwargs}
            return self.client.patch(url, body, format='json').status_code
        self.assertEqual(change(), 403)
        with self.settings(LOCAL_PORTFOLIO=True):
            self.assertEqual(change(desks=True), 400)
            self.assertEqual(change(desks=0), 400)
            self.assertEqual(change(desks=21), 400)
            self.assertEqual(change(role='DOCTOR'), 400)
            self.assertEqual(change(hospitalCode='third'), 403)
            self.assertEqual(change(), 200)
            self.assertEqual(change(), 409)
            results = self.client.get(reverse('city-availability')).json()['hospitals']
            site = next(h for h in results if h['id'] == 'first')
            self.assertEqual(site['practiceDesks'], 2)
            self.assertIsNone(site['avgOpdWaitMins'])  # No active queue at this site.
            self.assertNotIn('practiceWaiting', site)
            event = AuditEvent.objects.get(action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED)
            self.assertEqual(event.actor_id, self.manager.pk)
            self.assertEqual(event.hospital_id, self.wards[0].hospital_id)
            self.assertEqual(event.metadata, {'previousDesks': 1, 'practiceDesks': 2})
