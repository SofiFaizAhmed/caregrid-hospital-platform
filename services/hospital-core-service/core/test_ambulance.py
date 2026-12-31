from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from .models import AuditEvent, Hospital, PracticeTrip, PublicUserProfile, StaffProfile


@override_settings(LOCAL_PORTFOLIO=True)
class PracticeAmbulanceTests(TestCase):
    def setUp(self):
        self.url = reverse('practice-ambulance')
        self.api = APIClient()
        for code, city in [('first', 'one'), ('second', 'two')]:
            site = Hospital.objects.create(code=code, name=code, city=city, city_id=city,
                                           distance_km=0, practice_vehicles=1)
            StaffProfile.objects.create(user=self.user(code), role='TRIAGE_NURSE', hospital=site)
        self.visitor = self.user('visitor')
        self.other = self.user('other')
        for user in [self.visitor, self.other]:
            PublicUserProfile.objects.create(user=user, saved_city='one')
        self.nurse = get_user_model().objects.get(username='first')
        self.doctor = self.user('doctor')
        StaffProfile.objects.create(user=self.doctor, role='DOCTOR', hospital=self.nurse.staff_profile.hospital)
        self.manager = self.user('manager')
        StaffProfile.objects.create(user=self.manager, role='CITY_AUTHORITY', managed_city_id='one')

    def user(self, name):
        return get_user_model().objects.create_user(username=name)

    def read(self, user, site='first'):
        self.api.force_authenticate(user)
        return self.api.get(self.url, {'hospitalCode': site})

    def send(self, user, action='request', site='first', **fields):
        self.api.force_authenticate(user)
        return self.api.post(self.url, {'action': action, 'hospitalCode': site, **fields}, format='json')

    def test_private_handoff_and_release(self):
        response = self.send(self.visitor)
        self.assertIn('no-store', response['Cache-Control'])
        key = response.json()['trip']['id']
        self.assertIsNone(self.read(self.other).json()['trip'])
        self.assertEqual(self.send(self.other, 'cancel', tripId=key).status_code, 404)
        self.assertEqual(self.send(self.visitor, site='second').status_code, 409)
        data = self.read(self.nurse).json()
        self.assertEqual(data['trips'], [{'id': key, 'state': 'REQUESTED', 'unit': None}])
        self.assertNotIn('trips', self.read(self.manager).json())
        self.assertEqual(self.send(self.nurse, 'complete', tripId=key).status_code, 409)
        self.assertEqual(self.send(self.nurse, 'accept', tripId=key).json()['available'], 0)
        self.assertEqual(self.send(self.doctor, 'accept', tripId=key).status_code, 409)
        self.assertEqual(self.send(self.visitor, 'cancel', tripId=key).status_code, 409)
        self.assertEqual(self.read(self.visitor).json()['trip']['state'], 'ASSIGNED')
        other_key = self.send(self.other).json()['trip']['id']
        self.assertEqual(self.send(self.nurse, 'accept', tripId=other_key).status_code, 409)
        self.assertEqual(self.send(self.manager, 'resize', previous=1, total=0).status_code, 409)
        self.assertEqual(self.send(self.doctor, 'depart', tripId=key).status_code, 200)
        self.assertEqual(self.read(self.visitor).json()['trip']['state'], 'EN_ROUTE')
        after = self.send(self.nurse, 'complete', tripId=key).json()
        self.assertEqual((after['completed'], after['available'], after['waiting']), (1, 1, 1))
        self.assertEqual(self.read(self.visitor).json()['trip']['state'], 'COMPLETED')
        self.assertEqual(self.send(self.nurse, 'accept', tripId=other_key).json()['trips'][0]['unit'], 1)
        self.assertEqual(AuditEvent.objects.filter(action='PRACTICE_TRIP_UPDATED').count(), 6)

    def test_permissions_and_hospital_scope(self):
        self.assertIn(self.api.get(self.url).status_code, (401, 403))
        self.assertEqual(self.read(self.nurse, 'second').status_code, 404)
        self.assertEqual(self.read(self.manager, 'second').status_code, 404)
        self.assertEqual(self.send(self.manager, 'resize', site='second', previous=1, total=3).status_code, 404)
        self.assertEqual(self.send(self.nurse).status_code, 403)
        self.assertEqual(self.send(self.visitor, unit=9).status_code, 400)
        key = self.send(self.visitor).json()['trip']['id']
        for user in [self.visitor, self.manager]:
            self.assertEqual(self.send(user, 'accept', tripId=key).status_code, 403)
        for user in [self.visitor, self.nurse]:
            self.assertEqual(self.send(user, 'resize', previous=1, total=3).status_code, 403)
        other_staff = get_user_model().objects.get(username='second')
        self.assertEqual(self.send(other_staff, 'accept', tripId=key).status_code, 404)
        self.assertEqual(self.send(other_staff, 'accept', site='second', tripId=key).status_code, 404)
        self.assertEqual(self.send(self.visitor, 'cancel', tripId=key).json()['trip']['state'], 'CANCELLED')
        self.assertEqual(self.send(self.nurse, 'accept', tripId=key).status_code, 409)

    def test_fleet_bounds_and_pause(self):
        for value in [True, -1, 21, 1.5, '2']:
            self.assertEqual(self.send(self.manager, 'resize', previous=1, total=value).status_code, 400)
        self.assertEqual(self.send(self.manager, 'resize', previous=1, total=0).json()['total'], 0)
        self.assertEqual(self.send(self.visitor).status_code, 409)
        self.assertEqual(self.send(self.manager, 'resize', previous=1, total=2).status_code, 409)
        self.assertEqual(self.send(self.manager, 'resize', previous=0, total=3).json()['available'], 3)
        Hospital.objects.update(public_status_paused=True)
        self.assertEqual(self.send(self.visitor).status_code, 409)
        self.assertFalse(PracticeTrip.objects.exists())

    @override_settings(LOCAL_PORTFOLIO=False)
    def test_disabled_outside_the_disposable_preview(self):
        self.assertEqual(self.read(self.manager).status_code, 404)
        self.assertEqual(self.send(self.visitor).status_code, 404)
        self.assertEqual(self.send(self.manager, 'resize', previous=1, total=2).status_code, 404)
        self.assertFalse(PracticeTrip.objects.exists())
