"""Run the same handoff at every site, including cities outside the walkthrough."""
import io

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from .models import Bed, Hospital, OpdQueue, PublicUserProfile, Ward


@override_settings(HOSTED=True, HOSTED_PORTFOLIO=True, DEBUG=False)
class CatalogueWorkflowTests(TestCase):
    @staticmethod
    def signed_in(username):
        client = APIClient()
        client.force_authenticate(user=get_user_model().objects.get(username=username))
        return client

    def test_each_hospital_has_independent_capacity_queue_and_trip(self):
        cache.clear()
        self.addCleanup(cache.clear)
        call_command('seed_hosted_portfolio', stdout=io.StringIO())
        sites = list(Hospital.objects.order_by('code'))
        self.assertEqual(len(sites), 40)
        self.assertEqual(len({site.city_id for site in sites}), 6)
        for index, site in enumerate(sites):
            with self.subTest(code=site.code):
                self.exercise(site, sites[index - 1], sites)

    def exercise(self, site, other, sites):
        visitor = get_user_model().objects.create_user(username='visitor_' + site.code)
        PublicUserProfile.objects.create(user=visitor, saved_city=site.city)
        user = self.signed_in(visitor.username)
        nurse = self.signed_in('nurse_' + site.code)
        doctor = self.signed_in('doctor_' + site.code)
        admin = self.signed_in('admin_' + site.city_id)
        outside = self.signed_in('nurse_' + other.code)
        capacity = reverse('city-capacity')
        target = {'hospitalCode': site.code}

        def public():
            rows = user.get(reverse('city-availability')).json()['hospitals']
            return next(row for row in rows if row['id'] == site.code)

        def city():
            rows = admin.get(capacity).json()['hospitals']
            self.assertEqual({row['code'] for row in rows}, {s.code for s in sites if s.city_id == site.city_id})
            return next(row for row in rows if row['code'] == site.code)

        self.assertEqual(outside.get(reverse('hospital-beds', args=[site.code])).status_code, 403)
        before = public()['beds']['icu']
        ward = Ward.objects.get(hospital=site, ward_type='ICU')
        result = admin.post(reverse('ward-add-beds', args=[site.code, ward.pk]),
                            {'quantity': 1, 'dryRun': False}, format='json',
                            HTTP_IDEMPOTENCY_KEY='add-' + site.code)
        self.assertEqual(result.status_code, 201)
        self.assertEqual(public()['beds']['icu'], before)
        bed = Bed.objects.get(ward=ward, status=Bed.BedStatus.PENDING_CHECK)
        ready = nurse.post(reverse('bed-mark-ready', args=[bed.pk]), {
            'cleaningConfirmed': True, 'staffAndEquipmentReady': True,
        }, format='json')
        self.assertEqual(ready.status_code, 200)
        after = public()
        self.assertEqual(after['beds']['icu'], {key: value + 1 for key, value in before.items()})
        self.assertEqual(after['report']['bedAction'], 'updated')
        self.assertNotIn('activity', after)
        self.assertEqual(city()['activity'][0]['by'], 'nurse_' + site.code)

        queue = OpdQueue.objects.get(hospital=site)
        issued = nurse.post(reverse('queue-tokens', args=[queue.pk]),
                            {'patientReference': 'PRACTICE'}, format='json')
        self.assertEqual(issued.status_code, 201)
        self.assertEqual(public()['avgOpdWaitMins'], 10)
        self.assertEqual(admin.patch(capacity, {**target, 'desks': 2, 'previous': 1}, format='json').status_code, 200)
        self.assertEqual(public()['avgOpdWaitMins'], 5)
        self.assertEqual(nurse.post(reverse('queue-call-next', args=[queue.pk])).status_code, 200)
        self.assertEqual(public()['practiceWaiting'], 0)

        trips = reverse('practice-ambulance')
        response = user.post(trips, {**target, 'action': 'request'}, format='json')
        self.assertEqual(response.status_code, 200)
        trip = response.json()['trip']['id']
        self.assertEqual(outside.get(trips, target).status_code, 404)
        for action, state in [('accept', 'ASSIGNED'), ('depart', 'EN_ROUTE'), ('complete', 'COMPLETED')]:
            update = doctor.post(trips, {**target, 'action': action, 'tripId': trip}, format='json')
            self.assertEqual(update.status_code, 200)
            self.assertEqual(user.get(trips).json()['trip']['state'], state)
            self.assertEqual(admin.get(trips, target).json()['available'], 2 if action == 'complete' else 1)
