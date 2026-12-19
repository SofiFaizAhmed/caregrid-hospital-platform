from datetime import datetime
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management import call_command
from django.db import IntegrityError, transaction
from django.test import TestCase
from django.urls import reverse
from rest_framework_simplejwt.tokens import AccessToken

from core.management.commands.seed_caregrid import LOCAL_FALLBACK_DEMO_PASSWORD
from core.models import Bed, Hospital, StaffProfile, Ward
from core.services import compute_hospital_status


class HospitalWardBedModelTests(TestCase):
    def setUp(self):
        self.hospital = Hospital.objects.create(
            code='test-hosp-1',
            name='Metro Test Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.50'),
            emergency_phone='+91-11-2300-9999',
            avg_opd_wait_mins=15,
        )
        self.ward = Ward.objects.create(
            hospital=self.hospital,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )

    def test_duplicate_hospital_code_rejected(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Hospital.objects.create(
                    code='test-hosp-1',
                    name='Duplicate Code Hospital',
                    area='North',
                    city='New Delhi',
                    distance_km=Decimal('3.00'),
                    emergency_phone='+91-11-2300-8888',
                    avg_opd_wait_mins=20,
                )

    def test_duplicate_ward_name_within_hospital_rejected(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Ward.objects.create(
                    hospital=self.hospital,
                    name='ICU Ward',
                    ward_type=Ward.WardType.ICU,
                )

    def test_duplicate_bed_number_within_ward_rejected(self):
        Bed.objects.create(
            ward=self.ward,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Bed.objects.create(
                    ward=self.ward,
                    bed_number='ICU-001',
                    status=Bed.BedStatus.OCCUPIED,
                )

    def test_bed_defaults(self):
        bed = Bed.objects.create(ward=self.ward, bed_number='ICU-002')
        self.assertEqual(bed.status, Bed.BedStatus.AVAILABLE)
        self.assertIsNone(bed.hold_expires_at)
        self.assertEqual(bed.version, 1)


class SeedCareGridCommandTests(TestCase):
    def test_seed_command_matches_counts_and_is_idempotent(self):
        call_command('seed_caregrid')
        call_command('seed_caregrid')

        self.assertEqual(Hospital.objects.count(), 5)
        self.assertEqual(Ward.objects.count(), 15)
        self.assertEqual(Bed.objects.count(), 719)

        icu_available = Bed.objects.filter(
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).count()
        hdu_available = Bed.objects.filter(
            ward__ward_type=Ward.WardType.HDU,
            status=Bed.BedStatus.AVAILABLE,
        ).count()
        general_available = Bed.objects.filter(
            ward__ward_type=Ward.WardType.GENERAL,
            status=Bed.BedStatus.AVAILABLE,
        ).count()

        self.assertEqual(icu_available, 19)
        self.assertEqual(hdu_available, 24)
        self.assertEqual(general_available, 114)

        east_metro_icu_available = Bed.objects.filter(
            ward__hospital__code='hosp-003',
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).count()
        self.assertEqual(east_metro_icu_available, 0)


class ComputeHospitalStatusTests(TestCase):
    def test_status_thresholds(self):
        # NORMAL: strictly below 75% occupied
        self.assertEqual(compute_hospital_status(6, 20), 'NORMAL')     # 70.0% full
        self.assertEqual(compute_hospital_status(26, 100), 'NORMAL')   # 74.0% full

        # HIGH_LOAD: 75% to 85% occupied (inclusive)
        self.assertEqual(compute_hospital_status(5, 20), 'HIGH_LOAD')  # 75.0% full
        self.assertEqual(compute_hospital_status(3, 15), 'HIGH_LOAD')  # 80.0% full
        self.assertEqual(compute_hospital_status(3, 20), 'HIGH_LOAD')  # 85.0% full

        # DIVERSION: strictly above 85% occupied or 0 ICU beds available/total
        self.assertEqual(compute_hospital_status(14, 100), 'DIVERSION')  # 86.0% full
        self.assertEqual(compute_hospital_status(2, 16), 'DIVERSION')    # 87.5% full
        self.assertEqual(compute_hospital_status(0, 18), 'DIVERSION')    # 0 available
        self.assertEqual(compute_hospital_status(0, 0), 'DIVERSION')     # 0 total


class CityAvailabilityAPITests(TestCase):
    def setUp(self):
        self.url = reverse('city-availability')

    def test_seeded_endpoint_contract_ordering_and_single_query(self):
        call_command('seed_caregrid')

        # Inactive hospital must be excluded even with available beds.
        inactive = Hospital.objects.create(
            code='hosp-999',
            name='Decommissioned Clinic',
            area='Old District',
            city='New Delhi',
            distance_km=Decimal('0.50'),
            emergency_phone='+91-11-2300-9999',
            avg_opd_wait_mins=5,
            is_active=False,
        )
        inactive_icu = Ward.objects.create(
            hospital=inactive,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        Bed.objects.create(
            ward=inactive_icu,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )

        # Zero N+1 proof: 5 active hospitals, 15 wards, 719 beds -> exactly 1 SQL query.
        with self.assertNumQueries(1):
            response = self.client.get(self.url)

        self.assertEqual(response.status_code, 200)
        payload = response.json()

        # Exact top-level contract keys
        self.assertEqual(set(payload.keys()), {'updatedAt', 'hospitals'})
        self.assertIsInstance(payload['updatedAt'], str)
        self.assertTrue(payload['updatedAt'].endswith('Z'))
        parsed_ts = datetime.fromisoformat(payload['updatedAt'].replace('Z', '+00:00'))
        self.assertIsNotNone(parsed_ts.tzinfo)

        hospitals = payload['hospitals']
        self.assertEqual(len(hospitals), 5)

        # Ordered by distanceKm ascending and excludes inactive hosp-999
        self.assertEqual(
            [h['id'] for h in hospitals],
            ['hosp-001', 'hosp-002', 'hosp-004', 'hosp-003', 'hosp-005'],
        )
        self.assertEqual(
            [h['distanceKm'] for h in hospitals],
            [2.4, 4.8, 5.3, 6.1, 7.5],
        )

        # Exact per-hospital contract keys, types, and zero internal UUID / PII
        expected_hospital_keys = {
            'id',
            'name',
            'area',
            'distanceKm',
            'emergencyPhone',
            'beds',
            'avgOpdWaitMins',
            'status',
        }
        for item in hospitals:
            self.assertEqual(set(item.keys()), expected_hospital_keys)
            self.assertIsInstance(item['id'], str)
            self.assertIsInstance(item['name'], str)
            self.assertIsInstance(item['area'], str)
            self.assertIsInstance(item['distanceKm'], float)
            self.assertIsInstance(item['emergencyPhone'], str)
            self.assertIsInstance(item['avgOpdWaitMins'], int)
            self.assertIn(item['status'], {'NORMAL', 'HIGH_LOAD', 'DIVERSION'})
            self.assertEqual(set(item['beds'].keys()), {'icu', 'hdu', 'general'})
            for ward_counts in item['beds'].values():
                self.assertEqual(set(ward_counts.keys()), {'available', 'total'})
                self.assertIsInstance(ward_counts['available'], int)
                self.assertIsInstance(ward_counts['total'], int)

        by_code = {h['id']: h for h in hospitals}
        self.assertEqual(by_code['hosp-001']['status'], 'NORMAL')
        self.assertEqual(by_code['hosp-001']['beds'], {
            'icu': {'available': 6, 'total': 20},
            'hdu': {'available': 6, 'total': 15},
            'general': {'available': 28, 'total': 120},
        })
        self.assertEqual(by_code['hosp-002']['status'], 'HIGH_LOAD')
        self.assertEqual(by_code['hosp-002']['beds']['icu'], {'available': 3, 'total': 15})
        self.assertEqual(by_code['hosp-003']['status'], 'DIVERSION')
        self.assertEqual(by_code['hosp-003']['beds']['icu'], {'available': 0, 'total': 18})
        self.assertEqual(by_code['hosp-004']['status'], 'NORMAL')
        self.assertEqual(by_code['hosp-004']['beds']['icu'], {'available': 8, 'total': 24})
        self.assertEqual(by_code['hosp-005']['status'], 'DIVERSION')
        self.assertEqual(by_code['hosp-005']['beds']['icu'], {'available': 2, 'total': 16})

    def test_only_available_beds_count_as_available_and_query_count_stays_constant(self):
        h1 = Hospital.objects.create(
            code='dyn-001',
            name='Alpha Hospital',
            area='West',
            distance_km=Decimal('3.20'),
            emergency_phone='+91-11-2300-2001',
            avg_opd_wait_mins=12,
        )
        icu_ward = Ward.objects.create(
            hospital=h1, name='ICU A', ward_type=Ward.WardType.ICU
        )
        Bed.objects.bulk_create([
            Bed(ward=icu_ward, bed_number='ICU-1', status=Bed.BedStatus.AVAILABLE),
            Bed(ward=icu_ward, bed_number='ICU-2', status=Bed.BedStatus.HELD),
            Bed(ward=icu_ward, bed_number='ICU-3', status=Bed.BedStatus.CLEANING),
            Bed(ward=icu_ward, bed_number='ICU-4', status=Bed.BedStatus.OCCUPIED),
        ])

        h2 = Hospital.objects.create(
            code='dyn-002',
            name='Beta Hospital',
            area='East',
            distance_km=Decimal('1.10'),
            emergency_phone='+91-11-2300-2002',
            avg_opd_wait_mins=25,
        )
        h2_icu = Ward.objects.create(
            hospital=h2, name='ICU B', ward_type=Ward.WardType.ICU
        )
        Bed.objects.create(
            ward=h2_icu, bed_number='ICU-1', status=Bed.BedStatus.AVAILABLE
        )

        with self.assertNumQueries(1):
            response = self.client.get(self.url)

        self.assertEqual(response.status_code, 200)
        hospitals = response.json()['hospitals']
        self.assertEqual([h['id'] for h in hospitals], ['dyn-002', 'dyn-001'])

        beta, alpha = hospitals
        self.assertEqual(beta['beds']['icu'], {'available': 1, 'total': 1})
        self.assertEqual(beta['beds']['hdu'], {'available': 0, 'total': 0})
        self.assertEqual(beta['beds']['general'], {'available': 0, 'total': 0})
        self.assertEqual(beta['status'], 'NORMAL')

        # 1 available of 4 total = 75% occupied -> HIGH_LOAD
        self.assertEqual(alpha['beds']['icu'], {'available': 1, 'total': 4})
        self.assertEqual(alpha['status'], 'HIGH_LOAD')


class StaffProfileModelTests(TestCase):
    def test_hospital_scoped_role_requires_hospital(self):
        user = get_user_model().objects.create_user(
            username='scoped_no_hosp', password='StrongTestPassword!1'
        )
        profile = StaffProfile(
            user=user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=None,
        )
        with self.assertRaises(ValidationError):
            profile.full_clean()

        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                StaffProfile.objects.create(
                    user=user,
                    role=StaffProfile.Role.TRIAGE_NURSE,
                    hospital=None,
                )

    def test_city_authority_allows_null_hospital(self):
        user = get_user_model().objects.create_user(
            username='city_test_user', password='StrongTestPassword!1'
        )
        profile = StaffProfile.objects.create(
            user=user,
            role=StaffProfile.Role.CITY_AUTHORITY,
            hospital=None,
        )
        profile.full_clean()
        self.assertIsNone(profile.hospital)


class JWTAuthAndMultiTenantRBACTests(TestCase):
    def setUp(self):
        call_command('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.refresh_url = reverse('auth-refresh')
        self.me_url = reverse('auth-me')
        self.public_url = reverse('city-availability')
        self.healthz_url = reverse('healthz')
        self.hosp1_beds_url = reverse('hospital-beds', args=['hosp-001'])
        self.hosp2_beds_url = reverse('hospital-beds', args=['hosp-002'])
        self.demo_password = LOCAL_FALLBACK_DEMO_PASSWORD

    def _login(self, username, password=None):
        return self.client.post(
            self.login_url,
            {
                'username': username,
                'password': password or self.demo_password,
            },
            content_type='application/json',
        )

    def test_public_endpoints_remain_accessible_without_auth(self):
        health_response = self.client.get(self.healthz_url)
        self.assertEqual(health_response.status_code, 200)

        public_response = self.client.get(self.public_url)
        self.assertEqual(public_response.status_code, 200)
        self.assertEqual(len(public_response.json()['hospitals']), 5)

    def test_protected_endpoints_return_401_when_unauthenticated(self):
        self.assertEqual(self.client.get(self.me_url).status_code, 401)
        self.assertEqual(self.client.get(self.hosp1_beds_url).status_code, 401)

    def test_jwt_login_embeds_custom_claims_and_refresh_works(self):
        login_res = self._login('nurse_hosp001')
        self.assertEqual(login_res.status_code, 200)
        tokens = login_res.json()
        self.assertIn('access', tokens)
        self.assertIn('refresh', tokens)

        decoded = AccessToken(tokens['access'])
        self.assertEqual(decoded['username'], 'nurse_hosp001')
        self.assertEqual(decoded['role'], StaffProfile.Role.TRIAGE_NURSE)
        self.assertEqual(decoded['hospital_code'], 'hosp-001')

        refresh_res = self.client.post(
            self.refresh_url,
            {'refresh': tokens['refresh']},
            content_type='application/json',
        )
        self.assertEqual(refresh_res.status_code, 200)
        new_access = refresh_res.json()['access']

        me_res = self.client.get(
            self.me_url,
            HTTP_AUTHORIZATION=f'Bearer {new_access}',
        )
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(
            me_res.json(),
            {
                'username': 'nurse_hosp001',
                'role': StaffProfile.Role.TRIAGE_NURSE,
                'hospitalCode': 'hosp-001',
            },
        )

    def test_nurse_scoped_to_own_hospital_only(self):
        access = self._login('nurse_hosp001').json()['access']
        headers = {'HTTP_AUTHORIZATION': f'Bearer {access}'}

        own_res = self.client.get(self.hosp1_beds_url, **headers)
        self.assertEqual(own_res.status_code, 200)
        own_data = own_res.json()
        self.assertEqual(own_data['hospitalCode'], 'hosp-001')
        # Seeded hosp-001: 20 ICU + 15 HDU + 120 General = 155 beds
        self.assertEqual(len(own_data['beds']), 155)
        self.assertEqual(
            set(own_data['beds'][0].keys()),
            {'id', 'bedNumber', 'wardName', 'wardType', 'status', 'holdExpiresAt'},
        )

        other_res = self.client.get(self.hosp2_beds_url, **headers)
        self.assertEqual(other_res.status_code, 403)

    def test_city_authority_can_access_all_active_hospitals(self):
        login_res = self._login('city_admin')
        self.assertEqual(login_res.status_code, 200)
        access = login_res.json()['access']
        decoded = AccessToken(access)
        self.assertEqual(decoded['role'], StaffProfile.Role.CITY_AUTHORITY)
        self.assertIsNone(decoded['hospital_code'])

        headers = {'HTTP_AUTHORIZATION': f'Bearer {access}'}
        me_res = self.client.get(self.me_url, **headers)
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(
            me_res.json(),
            {
                'username': 'city_admin',
                'role': StaffProfile.Role.CITY_AUTHORITY,
                'hospitalCode': None,
            },
        )

        h1_res = self.client.get(self.hosp1_beds_url, **headers)
        h2_res = self.client.get(self.hosp2_beds_url, **headers)
        missing_res = self.client.get(
            reverse('hospital-beds', args=['hosp-does-not-exist']), **headers
        )
        self.assertEqual(h1_res.status_code, 200)
        self.assertEqual(len(h1_res.json()['beds']), 155)
        self.assertEqual(h2_res.status_code, 200)
        self.assertEqual(len(h2_res.json()['beds']), 122)
        self.assertEqual(missing_res.status_code, 404)

    def test_user_without_staff_profile_denied_hospital_beds(self):
        get_user_model().objects.create_user(
            username='no_profile_user', password='StrongTestPassword!1'
        )
        access = self._login('no_profile_user', 'StrongTestPassword!1').json()['access']
        res = self.client.get(
            self.hosp1_beds_url,
            HTTP_AUTHORIZATION=f'Bearer {access}',
        )
        self.assertEqual(res.status_code, 403)
