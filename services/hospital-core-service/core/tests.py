import json
import logging
import re
import secrets
import sys
import threading
import types
from datetime import datetime, timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch

from django.contrib import admin
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import DatabaseError, IntegrityError, connections, transaction
from django.test import RequestFactory, TestCase, TransactionTestCase, override_settings
from django.urls import clear_url_caches, reverse
from django.utils import timezone
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from config.settings import build_database_config, build_security_settings
from config.urls import build_urlpatterns
from core.models import (
    TRACKING_CODE_ALPHABET,
    Admission,
    AuditEvent,
    Bed,
    BedAdditionBatch,
    Hospital,
    OpdQueue,
    OpdToken,
    PublicUserProfile,
    StaffProfile,
    Ward,
    generate_tracking_code,
)
from core.services import (
    PUBLIC_TOKEN_NOTICE,
    BedConflictError,
    QueueConflictError,
    add_beds_to_ward,
    admit_patient,
    call_next_opd_token,
    compute_hospital_status,
    discharge_bed,
    hold_bed,
    issue_opd_token,
    record_audit_event,
    release_bed_hold,
    update_hospital_profile,
    update_opd_queue,
    update_opd_token,
)
from core.views import (
    AuthLoginRateThrottle,
    AuthRefreshRateThrottle,
    PublicTokenLookupThrottle,
    SignupRateThrottle,
)


TEST_PASSWORD = secrets.token_urlsafe(32)


def seed_test_data(command, *args, **kwargs):
    # Keep local fixtures and their temporary credentials out of hosted mode.
    env = {'CAREGRID_DEMO_PASSWORD': TEST_PASSWORD}
    if '--require-env-passwords' not in args:
        for role in ('NURSE', 'HOSPITAL_ADMIN', 'CITY_ADMIN'):
            env[f'CAREGRID_DEMO_{role}_PASSWORD'] = ''
    with override_settings(DEBUG=True), patch.dict('os.environ', env):
        call_command(command, *args, **kwargs)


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
        seed_test_data('seed_caregrid')
        seed_test_data('seed_caregrid')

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

        self.assertEqual(OpdQueue.objects.count(), 3)
        self.assertEqual(OpdToken.objects.count(), 9)
        h1_gen = OpdQueue.objects.get(hospital__code='hosp-001', code='GEN-OPD')
        self.assertEqual(h1_gen.last_token_seq, 5)
        self.assertTrue(
            OpdToken.objects.filter(
                tracking_code='CG-6W2Y-4B9H',
                status=OpdToken.Status.TEMPORARILY_UNAVAILABLE,
                missed_call_count=1,
            ).exists()
        )

        # Verify admin_hosp001 is seeded safely as HOSPITAL_ADMIN for hosp-001.
        admin_user = get_user_model().objects.get(username='admin_hosp001')
        self.assertFalse(admin_user.is_staff)
        self.assertFalse(admin_user.is_superuser)
        admin_profile = StaffProfile.objects.get(user=admin_user)
        self.assertEqual(admin_profile.role, StaffProfile.Role.HOSPITAL_ADMIN)
        self.assertEqual(admin_profile.hospital.code, 'hosp-001')

    @override_settings(DEBUG=False)
    def test_hosted_seed_keeps_accounts_locked_and_queues_empty(self):
        for command in ('seed_caregrid', 'seed_maharashtra_demo', 'seed_multi_city_demo'):
            call_command(command, stdout=StringIO())
        users = get_user_model().objects.all()
        self.assertGreater(users.count(), 0)
        self.assertTrue(all(not account.has_usable_password() for account in users))
        self.assertFalse(OpdToken.objects.exists())
        self.assertFalse(OpdQueue.objects.exclude(last_token_seq=0).exists())

    def test_repeating_setup_preserves_edits_and_never_assigns_existing_users(self):
        unassigned = get_user_model().objects.create_user(username='nurse_hosp001')
        seed_test_data('seed_caregrid')
        hospital = Hospital.objects.get(code='hosp-001')
        Hospital.objects.filter(pk=hospital.pk).update(name='Local training ward', is_active=False)
        OpdQueue.objects.filter(hospital=hospital).update(is_active=False)
        seed_test_data('seed_caregrid')
        hospital.refresh_from_db()
        self.assertEqual(hospital.name, 'Local training ward')
        self.assertFalse(hospital.is_active)
        self.assertFalse(OpdQueue.objects.filter(hospital=hospital, is_active=True).exists())
        self.assertFalse(StaffProfile.objects.filter(user=unassigned).exists())

    def test_seed_uses_separate_role_passwords_and_preserves_existing_mismatch(self):
        user_model = get_user_model()
        # Existing admin_hosp001 with mismatched role (DOCTOR) must NOT be overwritten.
        hosp1 = Hospital.objects.create(
            code='hosp-001',
            name='City General Hospital',
            area='Central District',
            city='New Delhi',
            distance_km=Decimal('2.40'),
            emergency_phone='+91-11-2300-1001',
            avg_opd_wait_mins=22,
        )
        existing_admin = user_model.objects.create_user(
            username='admin_hosp001',
            password='ExistingDoctorPass!1',
        )
        StaffProfile.objects.create(
            user=existing_admin,
            role=StaffProfile.Role.DOCTOR,
            hospital=hosp1,
        )

        env = {
            'CAREGRID_DEMO_NURSE_PASSWORD': 'Nurse-Unique-Password-2026!',
            'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD': 'HospAdmin-Unique-Password-2026!',
            'CAREGRID_DEMO_CITY_ADMIN_PASSWORD': 'CityAdmin-Unique-Password-2026!',
        }
        with patch.dict('os.environ', env, clear=False):
            seed_test_data('seed_caregrid', '--require-env-passwords')

        # Existing mismatched StaffProfile preserved.
        existing_admin.refresh_from_db()
        self.assertEqual(existing_admin.staff_profile.role, StaffProfile.Role.DOCTOR)
        self.assertTrue(existing_admin.check_password('ExistingDoctorPass!1'))

        # Newly created accounts each received their distinct role password.
        nurse1 = user_model.objects.get(username='nurse_hosp001')
        nurse2 = user_model.objects.get(username='nurse_hosp002')
        city = user_model.objects.get(username='city_admin')
        self.assertTrue(nurse1.check_password(env['CAREGRID_DEMO_NURSE_PASSWORD']))
        self.assertTrue(nurse2.check_password(env['CAREGRID_DEMO_NURSE_PASSWORD']))
        self.assertTrue(city.check_password(env['CAREGRID_DEMO_CITY_ADMIN_PASSWORD']))
        self.assertFalse(city.check_password(env['CAREGRID_DEMO_NURSE_PASSWORD']))

    def test_seed_require_env_passwords_fails_closed_before_db_writes(self):
        base_env = {
            'CAREGRID_DEMO_NURSE_PASSWORD': 'Nurse-Unique-Password-2026!',
            'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD': 'HospAdmin-Unique-Password-2026!',
            'CAREGRID_DEMO_CITY_ADMIN_PASSWORD': 'CityAdmin-Unique-Password-2026!',
        }
        bad_cases = [
            {**base_env, 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD': ''},
            {**base_env, 'CAREGRID_DEMO_CITY_ADMIN_PASSWORD': 'short-pw'},
            {**base_env, 'CAREGRID_DEMO_NURSE_PASSWORD': TEST_PASSWORD},
            {**base_env, 'CAREGRID_DEMO_CITY_ADMIN_PASSWORD': base_env['CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD']},
            {**base_env, 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD': base_env['CAREGRID_DEMO_NURSE_PASSWORD']},
        ]
        for bad_env in bad_cases:
            with patch.dict('os.environ', bad_env, clear=False):
                with self.assertRaises(CommandError):
                    seed_test_data('seed_caregrid', '--require-env-passwords')
            # Zero DB records created when validation fails.
            self.assertEqual(Hospital.objects.count(), 0)
            self.assertEqual(StaffProfile.objects.count(), 0)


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
        seed_test_data('seed_caregrid')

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
            'latitude',
            'longitude',
            'emergencyPhone',
            'beds',
            'avgOpdWaitMins',
            'status',
            'publicStatusPaused',
            'publicNotice',
            'publicPausedAt',
            'lastUpdated',
        }
        for item in hospitals:
            self.assertEqual(set(item.keys()), expected_hospital_keys)
            self.assertIsInstance(item['id'], str)
            self.assertIsInstance(item['name'], str)
            self.assertIsInstance(item['area'], str)
            self.assertIsInstance(item['distanceKm'], float)
            self.assertIsInstance(item['latitude'], float)
            self.assertIsInstance(item['longitude'], float)
            self.assertEqual(item['emergencyPhone'], 'Contact unavailable')
            self.assertIsInstance(item['avgOpdWaitMins'], int)
            self.assertIn(item['status'], {'NORMAL', 'HIGH_LOAD', 'DIVERSION', 'PAUSED'})
            self.assertIs(item['publicStatusPaused'], False)
            self.assertIsNone(item['publicNotice'])
            self.assertIsNone(item['publicPausedAt'])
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


class PublicCityFilteringTests(TestCase):
    def setUp(self):
        self.cities_url = reverse('public-cities')
        self.availability_url = reverse('city-availability')

        # Fictional City A: 1 live, 1 paused, 1 inactive, 1 case/whitespace variant
        self.nd_live = Hospital.objects.create(
            code='nd-live',
            name='Central General A',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('2.00'),
            emergency_phone='+91-11-2300-6001',
            avg_opd_wait_mins=18,
            is_active=True,
        )
        nd_icu = Ward.objects.create(
            hospital=self.nd_live, name='ICU', ward_type=Ward.WardType.ICU
        )
        Bed.objects.create(
            ward=nd_icu, bed_number='ICU-1', status=Bed.BedStatus.AVAILABLE
        )

        self.nd_paused = Hospital.objects.create(
            code='nd-paused',
            name='North Paused Clinic',
            area='North',
            city='  new   delhi  ',
            distance_km=Decimal('4.00'),
            emergency_phone='+91-11-2300-6002',
            avg_opd_wait_mins=30,
            is_active=True,
            public_status_paused=True,
            public_pause_reason='Scheduled audit in progress.',
            public_paused_at=timezone.now(),
        )
        nd_p_icu = Ward.objects.create(
            hospital=self.nd_paused, name='ICU', ward_type=Ward.WardType.ICU
        )
        Bed.objects.create(
            ward=nd_p_icu, bed_number='ICU-1', status=Bed.BedStatus.AVAILABLE
        )

        Hospital.objects.create(
            code='nd-inactive',
            name='Closed Clinic',
            area='South',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-6003',
            avg_opd_wait_mins=0,
            is_active=False,
        )

        # Fictional City B: 2 case variants (both active)
        self.pune_hosp = Hospital.objects.create(
            code='pn-live',
            name='Deccan Care Center',
            area='West',
            city='pune',
            distance_km=Decimal('3.00'),
            emergency_phone='+91-20-2300-6011',
            avg_opd_wait_mins=15,
            is_active=True,
        )
        pn_icu = Ward.objects.create(
            hospital=self.pune_hosp, name='ICU', ward_type=Ward.WardType.ICU
        )
        Bed.objects.create(
            ward=pn_icu, bed_number='ICU-1', status=Bed.BedStatus.AVAILABLE
        )
        self.pune_cap = Hospital.objects.create(
            code='pn-cap',
            name='Riverfront Medical',
            area='East',
            city='Pune',
            distance_km=Decimal('5.00'),
            emergency_phone='+91-20-2300-6012',
            avg_opd_wait_mins=22,
            is_active=True,
        )

        # Fictional City C: only a paused active hospital (must still appear in /cities)
        self.jaipur_paused = Hospital.objects.create(
            code='jp-paused',
            name='Pink City Care',
            area='Central',
            city='Jaipur',
            distance_km=Decimal('2.50'),
            emergency_phone='+91-14-2300-6021',
            avg_opd_wait_mins=10,
            is_active=True,
            public_status_paused=True,
        )

        # Fictional City D: only inactive hospital (must NOT appear in /cities)
        Hospital.objects.create(
            code='gh-inactive',
            name='Archived Hospital',
            area='Old',
            city='GhostCity',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-99-2300-6031',
            avg_opd_wait_mins=0,
            is_active=False,
        )

    def test_public_cities_sorted_deduplicated_and_excludes_inactive_only(self):
        with self.assertNumQueries(1):
            res = self.client.get(self.cities_url)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data['cities'], ['Jaipur', 'New Delhi', 'Pune'])
        self.assertEqual(
            data['cityOptions'],
            [
                {'cityId': 'jaipur', 'name': 'Jaipur', 'state': ''},
                {'cityId': 'new-delhi', 'name': 'New Delhi', 'state': 'Delhi'},
                {'cityId': 'pune', 'name': 'Pune', 'state': ''},
            ],
        )

    def test_city_filter_case_whitespace_paused_inactive_and_single_query(self):
        # Case-insensitive + extra whitespace matches both New Delhi rows, excludes inactive & Pune.
        with self.assertNumQueries(1):
            res = self.client.get(self.availability_url, {'city': '  NEW   delhi  '})
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(set(data.keys()), {'updatedAt', 'hospitals'})
        self.assertEqual([h['id'] for h in data['hospitals']], ['nd-live', 'nd-paused'])

        paused = data['hospitals'][1]
        self.assertEqual(paused['status'], 'PAUSED')
        self.assertIs(paused['publicStatusPaused'], True)
        self.assertEqual(
            paused['beds'],
            {
                'icu': {'available': None, 'total': None},
                'hdu': {'available': None, 'total': None},
                'general': {'available': None, 'total': None},
            },
        )

        # City B returns only Pune hospitals.
        pune_res = self.client.get(self.availability_url, {'city': 'PUNE'})
        self.assertEqual(pune_res.status_code, 200)
        self.assertEqual(
            [h['id'] for h in pune_res.json()['hospitals']],
            ['pn-live', 'pn-cap'],
        )

        # Whitespace-only city param behaves as unfiltered.
        unfiltered = self.client.get(self.availability_url, {'city': '   '})
        self.assertEqual(unfiltered.status_code, 200)
        self.assertEqual(len(unfiltered.json()['hospitals']), 5)

        # Unknown city returns empty list (never substitutes another city) and null updatedAt.
        unknown = self.client.get(self.availability_url, {'city': 'NonExistentCity'})
        self.assertEqual(unknown.status_code, 200)
        self.assertEqual(unknown.json()['hospitals'], [])
        self.assertIsNone(unknown.json()['updatedAt'])

    def test_city_availability_updated_at_reflects_real_mutations_not_read_time(self):
        import time

        # Back-to-back reads with zero mutations return the exact same updatedAt (1 query each).
        with self.assertNumQueries(1):
            r1 = self.client.get(self.availability_url, {'city': 'New Delhi'})
        self.assertEqual(r1.status_code, 200)
        ts1 = r1.json()['updatedAt']
        self.assertIsNotNone(ts1)
        h1_before = next(h for h in r1.json()['hospitals'] if h['id'] == 'nd-live')
        self.assertIsNotNone(h1_before['lastUpdated'])

        time.sleep(1.05)
        with self.assertNumQueries(1):
            r2 = self.client.get(self.availability_url, {'city': 'New Delhi'})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()['updatedAt'], ts1)
        h1_r2 = next(h for h in r2.json()['hospitals'] if h['id'] == 'nd-live')
        self.assertEqual(h1_r2['lastUpdated'], h1_before['lastUpdated'])

        # Paused hospital exposes lastUpdated=None and is excluded from top-level updatedAt.
        paused_item = next(h for h in r2.json()['hospitals'] if h['id'] == 'nd-paused')
        self.assertIsNone(paused_item['lastUpdated'])

        # Updating a bed advances both the hospital's lastUpdated and top-level updatedAt.
        hosp_live = Hospital.objects.get(code='nd-live')
        ward = Ward.objects.create(
            hospital=hosp_live,
            name='ICU Timestamp Ward',
            ward_type=Ward.WardType.ICU,
        )
        bed = Bed.objects.create(
            ward=ward,
            bed_number='ICU-TS1',
            status=Bed.BedStatus.CLEANING,
        )
        nurse = get_user_model().objects.create_user(
            username='ts_verify_nurse',
            password='Ts-Verify-Password-9!',
        )
        profile = StaffProfile.objects.create(
            user=nurse,
            hospital=hosp_live,
            role=StaffProfile.Role.TRIAGE_NURSE,
        )
        from .services import mark_bed_ready

        time.sleep(1.05)
        mark_bed_ready(
            bed.id,
            cleaning_confirmed=True,
            staff_and_equipment_ready=True,
            user=nurse,
            profile=profile,
        )
        r3 = self.client.get(self.availability_url, {'city': 'New Delhi'})
        self.assertEqual(r3.status_code, 200)
        ts3 = r3.json()['updatedAt']
        h1_after = next(h for h in r3.json()['hospitals'] if h['id'] == 'nd-live')
        self.assertGreater(h1_after['lastUpdated'], h1_before['lastUpdated'])
        self.assertGreater(ts3, ts1)

        # City with only paused hospitals returns updatedAt: None.
        Hospital.objects.filter(code='nd-live').update(public_status_paused=True)
        r_all_paused = self.client.get(self.availability_url, {'city': 'New Delhi'})
        self.assertEqual(r_all_paused.status_code, 200)
        self.assertIsNone(r_all_paused.json()['updatedAt'])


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
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.refresh_url = reverse('auth-refresh')
        self.me_url = reverse('auth-me')
        self.public_url = reverse('city-availability')
        self.healthz_url = reverse('healthz')
        self.hosp1_beds_url = reverse('hospital-beds', args=['hosp-001'])
        self.hosp2_beds_url = reverse('hospital-beds', args=['hosp-002'])
        self.demo_password = TEST_PASSWORD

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
            {
                'id',
                'bedNumber',
                'wardName',
                'wardType',
                'status',
                'heldBy',
                'holdExpiresAt',
                'updatedAt',
                'version',
                'activeAdmissionId',
            },
        )
        self.assertIsNone(own_data['beds'][0]['heldBy'])
        self.assertEqual(own_data['beds'][0]['version'], 1)
        self.assertIsNone(own_data['beds'][0]['activeAdmissionId'])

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
        user = get_user_model().objects.create_user(
            username='no_profile_user', password='StrongTestPassword!1'
        )
        # Fail closed at login: never issue JWT tokens to a user without a profile.
        login_res = self._login('no_profile_user', 'StrongTestPassword!1')
        self.assertEqual(login_res.status_code, 403)
        self.assertNotIn('access', login_res.json())

        # Even with a pre-existing token, protected endpoints still fail closed with 403.
        access = str(RefreshToken.for_user(user).access_token)
        res = self.client.get(
            self.hosp1_beds_url,
            HTTP_AUTHORIZATION=f'Bearer {access}',
        )
        self.assertEqual(res.status_code, 403)


class BedHoldConcurrencyTests(TransactionTestCase):
    def test_ten_concurrent_threads_only_one_holds_bed(self):
        hospital = Hospital.objects.create(
            code='conc-hosp',
            name='Concurrency Test Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-7001',
            avg_opd_wait_mins=10,
        )
        icu_ward = Ward.objects.create(
            hospital=hospital,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        bed = Bed.objects.create(
            ward=icu_ward,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )

        user_model = get_user_model()
        nurses = []
        for idx in range(10):
            user = user_model.objects.create_user(
                username=f'race_nurse_{idx}',
                password='StrongTestPassword!1',
            )
            profile = StaffProfile.objects.create(
                user=user,
                role=StaffProfile.Role.TRIAGE_NURSE,
                hospital=hospital,
            )
            nurses.append((user, profile))

        barrier = threading.Barrier(10)
        results_lock = threading.Lock()
        successes = []
        conflicts = []
        unexpected_errors = []

        def attempt_hold(user, profile):
            try:
                barrier.wait(timeout=10)
                hold_bed(bed_id=bed.id, user=user, profile=profile)
                with results_lock:
                    successes.append(user)
            except BedConflictError:
                with results_lock:
                    conflicts.append(user)
            except Exception as exc:  # pragma: no cover - captured for assertion
                with results_lock:
                    unexpected_errors.append(exc)
            finally:
                connections.close_all()

        threads = [
            threading.Thread(target=attempt_hold, args=(user, profile))
            for user, profile in nurses
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive(), 'Worker thread did not finish cleanly.')

        self.assertEqual(unexpected_errors, [])
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(conflicts), 9)

        bed.refresh_from_db()
        self.assertEqual(bed.status, Bed.BedStatus.HELD)
        self.assertEqual(bed.held_by_id, successes[0].id)
        self.assertIsNotNone(bed.hold_expires_at)
        self.assertEqual(bed.version, 2)


class BedHoldAndAdmissionAPITests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.public_url = reverse('city-availability')
        self.admissions_url = reverse('create-admission')
        self.demo_password = TEST_PASSWORD

        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.icu_bed = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).order_by('bed_number').first()

        user_model = get_user_model()
        self.doctor_hosp1 = user_model.objects.create_user(
            username='doctor_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.doctor_hosp1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )
        self.pharmacy_hosp1 = user_model.objects.create_user(
            username='pharmacy_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.pharmacy_hosp1,
            role=StaffProfile.Role.PHARMACY_MANAGER,
            hospital=self.hosp1,
        )

    def _auth_header(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def _hosp1_icu_available(self):
        res = self.client.get(self.public_url)
        self.assertEqual(res.status_code, 200)
        hosp1 = next(h for h in res.json()['hospitals'] if h['id'] == 'hosp-001')
        return hosp1['beds']['icu']['available']

    def test_hold_conflict_and_expired_hold_takeover(self):
        nurse_headers = self._auth_header('nurse_hosp001')
        doctor_headers = self._auth_header('doctor_hosp001')
        hold_url = reverse('bed-hold', args=[self.icu_bed.id])

        # Initial hold succeeds and immediately drops public ICU availability (6 -> 5)
        self.assertEqual(self._hosp1_icu_available(), 6)
        res = self.client.post(hold_url, **nurse_headers)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data['status'], Bed.BedStatus.HELD)
        self.assertEqual(data['heldBy'], 'nurse_hosp001')
        self.assertEqual(data['version'], 2)
        self.assertEqual(self._hosp1_icu_available(), 5)

        # GET hospital beds immediately reflects heldBy and incremented version
        list_res = self.client.get(
            reverse('hospital-beds', args=['hosp-001']),
            **nurse_headers,
        )
        self.assertEqual(list_res.status_code, 200)
        listed_bed = next(
            b for b in list_res.json()['beds'] if b['id'] == str(self.icu_bed.id)
        )
        self.assertEqual(listed_bed['status'], Bed.BedStatus.HELD)
        self.assertEqual(listed_bed['heldBy'], 'nurse_hosp001')
        self.assertEqual(listed_bed['version'], 2)

        # Unexpired hold rejects second staff member with 409 Conflict
        conflict_res = self.client.post(hold_url, **doctor_headers)
        self.assertEqual(conflict_res.status_code, 409)

        # Simulate TTL expiration (>15 min ago); doctor can now take over the hold
        self.icu_bed.refresh_from_db()
        self.icu_bed.hold_expires_at = timezone.now() - timedelta(minutes=1)
        self.icu_bed.save(update_fields=['hold_expires_at'])

        takeover_res = self.client.post(hold_url, **doctor_headers)
        self.assertEqual(takeover_res.status_code, 200)
        self.assertEqual(takeover_res.json()['heldBy'], 'doctor_hosp001')
        self.assertEqual(takeover_res.json()['version'], 3)

    def test_cross_hospital_and_unauthorized_roles_return_403(self):
        hold_url = reverse('bed-hold', args=[self.icu_bed.id])
        admission_payload = {
            'bedId': str(self.icu_bed.id),
            'patientReference': 'PAT-2026-0099',
        }

        for username in ('nurse_hosp002', 'city_admin', 'pharmacy_hosp001'):
            headers = self._auth_header(username)
            hold_res = self.client.post(hold_url, **headers)
            self.assertEqual(hold_res.status_code, 403, f'{username} should get 403 on hold')

            admit_res = self.client.post(
                self.admissions_url,
                admission_payload,
                content_type='application/json',
                HTTP_IDEMPOTENCY_KEY=f'key-403-{username}',
                **headers,
            )
            self.assertEqual(admit_res.status_code, 403, f'{username} should get 403 on admit')

    def test_admission_requires_idempotency_key_and_deduplicates_retries(self):
        nurse_headers = self._auth_header('nurse_hosp001')
        doctor_headers = self._auth_header('doctor_hosp001')
        hold_url = reverse('bed-hold', args=[self.icu_bed.id])

        # Missing Idempotency-Key -> 400 Bad Request
        missing_key_res = self.client.post(
            self.admissions_url,
            {
                'bedId': str(self.icu_bed.id),
                'patientReference': 'PAT-2026-0042',
            },
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(missing_key_res.status_code, 400)

        # Nurse holds bed first; another staff member cannot admit onto nurse's active hold
        self.assertEqual(self.client.post(hold_url, **nurse_headers).status_code, 200)
        blocked_res = self.client.post(
            self.admissions_url,
            {
                'bedId': str(self.icu_bed.id),
                'patientReference': 'PAT-2026-0043',
            },
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='adm-blocked-001',
            **doctor_headers,
        )
        self.assertEqual(blocked_res.status_code, 409)

        # Nurse admits patient onto her held bed -> 201 Created
        first_res = self.client.post(
            self.admissions_url,
            {
                'bedId': str(self.icu_bed.id),
                'patientReference': 'PAT-2026-0042',
            },
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='adm-idem-001',
            **nurse_headers,
        )
        self.assertEqual(first_res.status_code, 201)
        first_data = first_res.json()
        self.assertEqual(first_data['status'], Admission.Status.ACTIVE)
        self.assertEqual(first_data['bedVersion'], 3)

        # Bed is OCCUPIED, hold fields cleared, public ICU remains 5 (down from 6)
        self.icu_bed.refresh_from_db()
        self.assertEqual(self.icu_bed.status, Bed.BedStatus.OCCUPIED)
        self.assertIsNone(self.icu_bed.held_by)
        self.assertIsNone(self.icu_bed.hold_expires_at)
        self.assertEqual(self._hosp1_icu_available(), 5)

        # Exact duplicate POST with same Idempotency-Key -> 200 OK, same admission ID, 1 DB row
        retry_res = self.client.post(
            self.admissions_url,
            {
                'bedId': str(self.icu_bed.id),
                'patientReference': 'PAT-2026-0042',
            },
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='adm-idem-001',
            **nurse_headers,
        )
        self.assertEqual(retry_res.status_code, 200)
        self.assertEqual(retry_res.json()['id'], first_data['id'])
        self.assertEqual(Admission.objects.count(), 1)

        # Trying to hold an OCCUPIED bed returns 409 Conflict
        occupied_hold_res = self.client.post(hold_url, **nurse_headers)
        self.assertEqual(occupied_hold_res.status_code, 409)


class OpdQueueAndTokenModelTests(TestCase):
    def setUp(self):
        self.hosp1 = Hospital.objects.create(
            code='opd-h1',
            name='Alpha Clinic',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.20'),
            emergency_phone='+91-11-2300-3001',
            avg_opd_wait_mins=0,
        )
        self.hosp2 = Hospital.objects.create(
            code='opd-h2',
            name='Beta Clinic',
            area='North',
            city='New Delhi',
            distance_km=Decimal('3.40'),
            emergency_phone='+91-11-2300-3002',
            avg_opd_wait_mins=0,
        )
        self.q1 = OpdQueue.objects.create(
            hospital=self.hosp1,
            code='GEN-OPD',
            name='General Medicine OPD',
        )
        self.q2 = OpdQueue.objects.create(
            hospital=self.hosp2,
            code='GEN-OPD',
            name='General Medicine OPD',
        )
        self.today = timezone.localdate()

    def test_generate_tracking_code_format_and_alphabet(self):
        pattern = re.compile(
            rf'^CG-[{TRACKING_CODE_ALPHABET}]{{4}}-[{TRACKING_CODE_ALPHABET}]{{4}}$'
        )
        codes = {generate_tracking_code() for _ in range(50)}
        self.assertEqual(len(codes), 50)
        for code in codes:
            self.assertRegex(code, pattern)
            for ambiguous in ('0', '1', 'I', 'O'):
                self.assertNotIn(ambiguous, code[3:])

    def test_duplicate_queue_code_within_hospital_rejected(self):
        # Same code allowed on a different hospital (self.q2 already succeeded).
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                OpdQueue.objects.create(
                    hospital=self.hosp1,
                    code='GEN-OPD',
                    name='Duplicate OPD',
                )

    def test_cross_queue_token_independence_and_same_queue_uniqueness(self):
        t1 = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=1,
            display_number='GEN-001',
            patient_reference='PAT-A1',
        )
        # Same sequence_number and display_number allowed on another hospital's queue.
        t2 = OpdToken.objects.create(
            queue=self.q2,
            service_date=self.today,
            sequence_number=1,
            display_number='GEN-001',
            patient_reference='PAT-B1',
        )
        self.assertNotEqual(t1.tracking_code, t2.tracking_code)

        # Duplicate sequence_number in same (queue, service_date) rejected.
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                OpdToken.objects.create(
                    queue=self.q1,
                    service_date=self.today,
                    sequence_number=1,
                    display_number='GEN-002',
                    patient_reference='PAT-A2',
                )

        # Duplicate display_number in same (queue, service_date) rejected.
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                OpdToken.objects.create(
                    queue=self.q1,
                    service_date=self.today,
                    sequence_number=2,
                    display_number='GEN-001',
                    patient_reference='PAT-A3',
                )

    def test_duplicate_tracking_code_rejected(self):
        OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=1,
            display_number='GEN-001',
            tracking_code='CG-AAAA-2222',
            patient_reference='PAT-U1',
        )
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                OpdToken.objects.create(
                    queue=self.q2,
                    service_date=self.today,
                    sequence_number=1,
                    display_number='GEN-001',
                    tracking_code='CG-AAAA-2222',
                    patient_reference='PAT-U2',
                )

    def test_priority_ordering_and_deterministic_tie_breaking(self):
        base_time = timezone.now()
        normal_later = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=2,
            display_number='GEN-002',
            patient_reference='PAT-N2',
            priority=OpdToken.Priority.NORMAL,
        )
        normal_earlier = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=1,
            display_number='GEN-001',
            patient_reference='PAT-N1',
            priority=OpdToken.Priority.NORMAL,
        )
        urgent = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=3,
            display_number='GEN-003',
            patient_reference='PAT-U1',
            priority=OpdToken.Priority.URGENT,
        )
        emergency = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=4,
            display_number='GEN-004',
            patient_reference='PAT-E1',
            priority=OpdToken.Priority.EMERGENCY,
        )

        # Force identical created_at timestamps on the two NORMAL tokens to test sequence tie-break.
        OpdToken.objects.filter(id__in=[normal_earlier.id, normal_later.id]).update(
            created_at=base_time
        )
        OpdToken.objects.filter(id=urgent.id).update(created_at=base_time + timedelta(seconds=5))
        OpdToken.objects.filter(id=emergency.id).update(created_at=base_time + timedelta(seconds=10))

        ordered_displays = list(
            OpdToken.objects.filter(queue=self.q1).values_list('display_number', flat=True)
        )
        self.assertEqual(ordered_displays, ['GEN-004', 'GEN-003', 'GEN-001', 'GEN-002'])

    def test_temporarily_unavailable_and_missed_call_count_persist(self):
        token = OpdToken.objects.create(
            queue=self.q1,
            service_date=self.today,
            sequence_number=1,
            display_number='GEN-001',
            patient_reference='PAT-M1',
            status=OpdToken.Status.TEMPORARILY_UNAVAILABLE,
            missed_call_count=2,
        )
        token.refresh_from_db()
        self.assertEqual(token.status, OpdToken.Status.TEMPORARILY_UNAVAILABLE)
        self.assertEqual(token.missed_call_count, 2)


class PublicTokenStatusAPITests(TestCase):
    def setUp(self):
        cache.clear()
        self.today = timezone.localdate()
        self.base_time = timezone.now() - timedelta(hours=1)

        self.hosp = Hospital.objects.create(
            code='pub-hosp',
            name='City Central Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('2.10'),
            emergency_phone='+91-11-2300-4001',
            avg_opd_wait_mins=20,
        )
        self.queue = OpdQueue.objects.create(
            hospital=self.hosp,
            code='GEN-OPD',
            name='General Medicine',
        )
        self.other_queue = OpdQueue.objects.create(
            hospital=self.hosp,
            code='ORT-OPD',
            name='Orthopedics',
        )

        # Active queue tokens (same queue + service_date)
        self.in_consult = self._make_token(
            seq=1,
            display='GEN-001',
            code='CG-INCN-1111',
            status=OpdToken.Status.IN_CONSULTATION,
            priority=OpdToken.Priority.NORMAL,
            created_at=self.base_time,
        )
        self.called = self._make_token(
            seq=2,
            display='GEN-002',
            code='CG-CALL-2222',
            status=OpdToken.Status.CALLED,
            priority=OpdToken.Priority.NORMAL,
            created_at=self.base_time + timedelta(seconds=10),
        )
        self.emergency = self._make_token(
            seq=6,
            display='GEN-006',
            code='CG-EMER-3333',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time + timedelta(seconds=60),
        )
        self.urgent = self._make_token(
            seq=5,
            display='GEN-005',
            code='CG-URGT-4444',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.URGENT,
            created_at=self.base_time + timedelta(seconds=50),
        )
        # Equal-priority NORMAL tie-breaks:
        # earlier created_at (seq 10) beats later created_at (seq 3)
        self.normal_older = self._make_token(
            seq=10,
            display='GEN-010',
            code='CG-NOLD-5555',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.NORMAL,
            created_at=self.base_time + timedelta(seconds=20),
        )
        self.normal_tie_low = self._make_token(
            seq=3,
            display='GEN-003',
            code='CG-NTLA-6666',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.NORMAL,
            created_at=self.base_time + timedelta(seconds=30),
        )
        self.normal_tie_high = self._make_token(
            seq=4,
            display='GEN-004',
            code='CG-NTLB-7777',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.NORMAL,
            created_at=self.base_time + timedelta(seconds=30),
        )

        # Excluded statuses (same queue + service_date)
        self.unavailable = self._make_token(
            seq=7,
            display='GEN-007',
            code='CG-UNAV-8888',
            status=OpdToken.Status.TEMPORARILY_UNAVAILABLE,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time,
            missed_call_count=1,
        )
        self.completed = self._make_token(
            seq=8,
            display='GEN-008',
            code='CG-DONE-9999',
            status=OpdToken.Status.COMPLETED,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time,
        )
        self.cancelled = self._make_token(
            seq=9,
            display='GEN-009',
            code='CG-CANC-AAAA',
            status=OpdToken.Status.CANCELLED,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time,
        )

        # Tokens in another queue or another service_date must not affect patientsAhead
        self._make_token(
            queue=self.other_queue,
            seq=1,
            display='ORT-001',
            code='CG-OTHR-BBBB',
            status=OpdToken.Status.CALLED,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time,
        )
        self._make_token(
            service_date=self.today - timedelta(days=1),
            seq=1,
            display='GEN-001',
            code='CG-YDAY-CCCC',
            status=OpdToken.Status.WAITING,
            priority=OpdToken.Priority.EMERGENCY,
            created_at=self.base_time,
        )

    def tearDown(self):
        cache.clear()

    def _make_token(
        self,
        seq,
        display,
        code,
        status,
        priority,
        created_at,
        queue=None,
        service_date=None,
        missed_call_count=0,
    ):
        token = OpdToken.objects.create(
            queue=queue or self.queue,
            service_date=service_date or self.today,
            sequence_number=seq,
            display_number=display,
            tracking_code=code,
            patient_reference=f'PAT-SECRET-{code}',
            priority=priority,
            status=status,
            missed_call_count=missed_call_count,
        )
        OpdToken.objects.filter(id=token.id).update(created_at=created_at)
        token.refresh_from_db()
        return token

    def _lookup_url(self):
        return reverse('public-token-status')

    def _lookup(self, payload, **kwargs):
        return self.client.post(
            self._lookup_url(),
            payload,
            content_type='application/json',
            **kwargs,
        )

    def _assert_no_store(self, response):
        self.assertEqual(response.get('Cache-Control'), 'no-store')
        self.assertEqual(response.get('Pragma'), 'no-cache')

    def test_post_lookup_headers_and_retired_get_route(self):
        res_ok = self._lookup({'trackingCode': self.called.tracking_code})
        self.assertEqual(res_ok.status_code, 200)
        self._assert_no_store(res_ok)

        res_missing = self._lookup({'trackingCode': 'CG-ZZZZ-9999'})
        self.assertEqual(res_missing.status_code, 404)
        self.assertEqual(res_missing.json(), {'detail': 'Token not found.'})
        self._assert_no_store(res_missing)

        # Old code-bearing GET route is retired completely (404, no redirect, no fallback).
        retired_res = self.client.get(
            f'/api/core/public/tokens/{self.called.tracking_code}'
        )
        self.assertEqual(retired_res.status_code, 404)
        self.assertIsNone(retired_res.get('Location'))

        # GET against the new lookup route must also be rejected (POST only).
        get_new_res = self.client.get(self._lookup_url())
        self.assertEqual(get_new_res.status_code, 405)
        self._assert_no_store(get_new_res)

    def test_post_lookup_rejects_non_json_content_types_with_415_no_store(self):
        synthetic_code = 'CG-9K8J-7H6G'
        form_res = self.client.post(
            self._lookup_url(),
            data=f'trackingCode={synthetic_code}',
            content_type='application/x-www-form-urlencoded',
        )
        self.assertEqual(form_res.status_code, 415)
        self._assert_no_store(form_res)
        self.assertNotIn(synthetic_code, form_res.content.decode('utf-8'))

        multipart_res = self.client.post(
            self._lookup_url(),
            data={'trackingCode': synthetic_code},
        )
        self.assertEqual(multipart_res.status_code, 415)
        self._assert_no_store(multipart_res)
        self.assertNotIn(synthetic_code, multipart_res.content.decode('utf-8'))

        malformed_json_res = self.client.post(
            self._lookup_url(),
            data='{not valid json',
            content_type='application/json',
        )
        self.assertEqual(malformed_json_res.status_code, 400)
        self._assert_no_store(malformed_json_res)

    def test_post_lookup_rejects_extra_fields_and_invalid_body_with_400_no_store(self):
        bad_payloads = [
            {},
            {'trackingCode': ''},
            {'trackingCode': '   '},
            {'trackingCode': 12345},
            {'trackingCode': None},
            {'trackingCode': 'GEN-001'},
            {'trackingCode': 'INVALID-SYNTHETIC-VALUE'},
            {'trackingCode': 'CG-ZZZZ-9999', 'extra': 'not-allowed'},
            {'trackingCode': 'CG-ZZZZ-9999', 'hospitalCode': 'hosp-001'},
            ['CG-ZZZZ-9999'],
        ]
        for body in bad_payloads:
            res = self._lookup(body)
            self.assertEqual(res.status_code, 400, f'Expected 400 for {type(body).__name__}')
            self._assert_no_store(res)
            self.assertNotIn('INVALID-SYNTHETIC-VALUE', res.content.decode('utf-8'))

    def test_post_lookup_does_not_emit_raw_tracking_code_in_logs(self):
        synthetic_code = 'CG-9K8J-7H6G'
        with self.assertLogs('core', level='INFO') as cm:
            logging.getLogger('core').info('token-lookup-log-probe')
            res_found = self._lookup({'trackingCode': self.called.tracking_code})
            res_missing = self._lookup({'trackingCode': synthetic_code})

        self.assertEqual(res_found.status_code, 200)
        self.assertEqual(res_missing.status_code, 404)
        combined = '\n'.join(cm.output)
        self.assertNotIn(self.called.tracking_code, combined)
        self.assertNotIn(synthetic_code, combined)

    def test_patients_ahead_priority_tie_breaking_and_statuses(self):
        # Active IN_CONSULTATION and CALLED tokens -> 0 ahead (1 SQL query)
        with self.assertNumQueries(1):
            res_called = self._lookup({'trackingCode': self.called.tracking_code})
        self.assertEqual(res_called.status_code, 200)
        self.assertEqual(res_called.json()['patientsAhead'], 0)
        self.assertEqual(res_called.json()['status'], 'CALLED')
        self._assert_no_store(res_called)

        res_in_consult = self._lookup({'trackingCode': self.in_consult.tracking_code})
        self.assertEqual(res_in_consult.status_code, 200)
        self.assertEqual(res_in_consult.json()['patientsAhead'], 0)
        self.assertEqual(res_in_consult.json()['status'], 'IN_CONSULTATION')

        # WAITING tokens -> exactly 2 SQL queries (token fetch + COUNT)
        with self.assertNumQueries(2):
            res_emergency = self._lookup({'trackingCode': self.emergency.tracking_code})
        self.assertEqual(res_emergency.status_code, 200)
        # Behind only in_consult and called
        self.assertEqual(res_emergency.json()['patientsAhead'], 2)
        self.assertEqual(res_emergency.json()['priority'], 'EMERGENCY')

        res_urgent = self._lookup({'trackingCode': self.urgent.tracking_code})
        self.assertEqual(res_urgent.json()['patientsAhead'], 3)
        self.assertEqual(res_urgent.json()['priority'], 'URGENT')

        # Equal priority NORMAL: older created_at (seq=10) beats newer created_at (seq=3)
        res_old = self._lookup({'trackingCode': self.normal_older.tracking_code})
        self.assertEqual(res_old.json()['patientsAhead'], 4)
        self.assertEqual(res_old.json()['priority'], 'NORMAL')

        # Same created_at: lower sequence_number (seq=3) beats higher (seq=4)
        res_tie_low = self._lookup({'trackingCode': self.normal_tie_low.tracking_code})
        res_tie_high = self._lookup({'trackingCode': self.normal_tie_high.tracking_code})
        self.assertEqual(res_tie_low.json()['patientsAhead'], 5)
        self.assertEqual(res_tie_high.json()['patientsAhead'], 6)

        # Excluded/non-waiting statuses -> None
        for token in (self.unavailable, self.completed, self.cancelled):
            res = self._lookup({'trackingCode': token.tracking_code})
            self.assertEqual(res.status_code, 200)
            self.assertIsNone(res.json()['patientsAhead'])

    def test_case_insensitive_tracking_code_and_rejects_display_number(self):
        res_lower = self._lookup({'trackingCode': self.urgent.tracking_code.lower()})
        self.assertEqual(res_lower.status_code, 200)
        self.assertEqual(res_lower.json()['trackingCode'], self.urgent.tracking_code)
        self._assert_no_store(res_lower)

        res_display = self._lookup({'trackingCode': 'GEN-001'})
        self.assertEqual(res_display.status_code, 400)
        self._assert_no_store(res_display)

        res_missing = self._lookup({'trackingCode': 'CG-ZZZZ-9999'})
        self.assertEqual(res_missing.status_code, 404)
        self.assertEqual(res_missing.json(), {'detail': 'Token not found.'})
        self._assert_no_store(res_missing)

    def test_response_contract_has_zero_pii(self):
        res = self._lookup({'trackingCode': self.unavailable.tracking_code})
        self.assertEqual(res.status_code, 200)
        self._assert_no_store(res)
        data = res.json()

        expected_keys = {
            'trackingCode',
            'displayNumber',
            'hospitalCode',
            'hospitalName',
            'queueCode',
            'department',
            'status',
            'priority',
            'serviceDate',
            'patientsAhead',
            'notice',
            'updatedAt',
        }
        self.assertEqual(set(data.keys()), expected_keys)
        for forbidden in (
            'patientReference',
            'createdBy',
            'updatedBy',
            'missedCallCount',
            'estimatedWaitMins',
        ):
            self.assertNotIn(forbidden, data)

        self.assertEqual(data['notice'], PUBLIC_TOKEN_NOTICE)
        self.assertTrue(data['updatedAt'].endswith('Z'))
        parsed_ts = datetime.fromisoformat(data['updatedAt'].replace('Z', '+00:00'))
        self.assertIsNotNone(parsed_ts.tzinfo)

    def test_rate_limiting_returns_429_when_exceeded(self):
        with patch.dict(
            PublicTokenLookupThrottle.THROTTLE_RATES,
            {'public_token_lookup': '2/min'},
        ):
            first = self._lookup({'trackingCode': self.called.tracking_code})
            second = self._lookup({'trackingCode': self.called.tracking_code})
            third = self._lookup({'trackingCode': self.called.tracking_code})

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(third.status_code, 429)
        self._assert_no_store(third)


class OpdQueueAPITests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.demo_password = TEST_PASSWORD
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.queue = OpdQueue.objects.get(hospital=self.hosp1, code='GEN-OPD')

        user_model = get_user_model()
        self.admin_hosp1 = user_model.objects.get(username='admin_hosp001')
        self.doctor_hosp1 = user_model.objects.create_user(
            username='opd_doctor_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.doctor_hosp1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )
        self.pharmacy_hosp1 = user_model.objects.create_user(
            username='opd_pharmacy_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.pharmacy_hosp1,
            role=StaffProfile.Role.PHARMACY_MANAGER,
            hospital=self.hosp1,
        )

    def tearDown(self):
        cache.clear()

    def _auth(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_hospital_admin_creates_queue_and_nurse_cannot(self):
        url = reverse('hospital-opd-queues', args=['hosp-001'])
        admin_headers = self._auth('admin_hosp001')
        nurse_headers = self._auth('nurse_hosp001')

        # Nurse can list queues (200) with accurate live counts
        list_res = self.client.get(url, **nurse_headers)
        self.assertEqual(list_res.status_code, 200)
        q_data = next(q for q in list_res.json()['queues'] if q['code'] == 'GEN-OPD')
        self.assertEqual(q_data['waitingCount'], 2)
        self.assertEqual(q_data['calledCount'], 1)
        self.assertEqual(q_data['inConsultationCount'], 1)
        self.assertEqual(q_data['temporarilyUnavailableCount'], 1)
        self.assertEqual(q_data['currentCalledDisplayNumber'], 'GEN-002')

        # Nurse cannot create queue -> 403
        nurse_create = self.client.post(
            url,
            {'code': 'DERM-OPD', 'name': 'Dermatology OPD'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(nurse_create.status_code, 403)

        # Hospital admin creates queue -> 201
        admin_create = self.client.post(
            url,
            {'code': 'derm-opd', 'name': 'Dermatology OPD'},
            content_type='application/json',
            **admin_headers,
        )
        self.assertEqual(admin_create.status_code, 201)
        self.assertEqual(admin_create.json()['code'], 'DERM-OPD')

        # Duplicate queue code -> 409
        dup_create = self.client.post(
            url,
            {'code': 'DERM-OPD', 'name': 'Duplicate Dermatology'},
            content_type='application/json',
            **admin_headers,
        )
        self.assertEqual(dup_create.status_code, 409)

    def test_cross_hospital_pharmacy_and_city_authority_forbidden(self):
        queues_url = reverse('hospital-opd-queues', args=['hosp-001'])
        tokens_url = reverse('queue-tokens', args=[self.queue.id])
        call_next_url = reverse('queue-call-next', args=[self.queue.id])
        sample_token = OpdToken.objects.filter(queue=self.queue).first()
        patch_url = reverse('opd-token-update', args=[sample_token.id])

        for username in ('nurse_hosp002', 'opd_pharmacy_hosp001', 'city_admin'):
            headers = self._auth(username)
            self.assertEqual(self.client.get(queues_url, **headers).status_code, 403)
            self.assertEqual(
                self.client.post(
                    queues_url,
                    {'code': 'ENT-OPD', 'name': 'ENT'},
                    content_type='application/json',
                    **headers,
                ).status_code,
                403,
            )
            self.assertEqual(self.client.get(tokens_url, **headers).status_code, 403)
            self.assertEqual(
                self.client.post(
                    tokens_url,
                    {'patientReference': 'PAT-X'},
                    content_type='application/json',
                    **headers,
                ).status_code,
                403,
            )
            self.assertEqual(self.client.post(call_next_url, **headers).status_code, 403)
            self.assertEqual(
                self.client.patch(
                    patch_url,
                    {'status': 'CANCELLED'},
                    content_type='application/json',
                    **headers,
                ).status_code,
                403,
            )

    def test_nurse_and_doctor_workflow_and_illegal_transitions(self):
        nurse_headers = self._auth('nurse_hosp001')
        doctor_headers = self._auth('opd_doctor_hosp001')
        tokens_url = reverse('queue-tokens', args=[self.queue.id])
        call_next_url = reverse('queue-call-next', args=[self.queue.id])

        # Nurse issues a NORMAL token (GEN-006)
        issue_res = self.client.post(
            tokens_url,
            {'patientReference': 'PAT-NEW-006', 'priority': 'NORMAL'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(issue_res.status_code, 201)
        new_token = issue_res.json()
        self.assertEqual(new_token['displayNumber'], 'GEN-006')
        self.assertEqual(new_token['priority'], 'NORMAL')
        self.assertEqual(new_token['status'], 'WAITING')

        # Public position for GEN-006 before escalation:
        # behind GEN-001 (IN_CONSULTATION), GEN-002 (CALLED), GEN-005 (EMERGENCY), GEN-004 (URGENT) = 4
        pub_url = reverse('public-token-status')
        self.assertEqual(
            self.client.post(
                pub_url,
                {'trackingCode': new_token['trackingCode']},
                content_type='application/json',
            ).json()['patientsAhead'],
            4,
        )

        # Nurse escalates GEN-006 to EMERGENCY -> jumps behind GEN-005 (3 ahead)
        patch_new_url = reverse('opd-token-update', args=[new_token['id']])
        esc_res = self.client.patch(
            patch_new_url,
            {'priority': 'EMERGENCY'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(esc_res.status_code, 200)
        self.assertEqual(esc_res.json()['priority'], 'EMERGENCY')
        self.assertEqual(
            self.client.post(
                pub_url,
                {'trackingCode': new_token['trackingCode']},
                content_type='application/json',
            ).json()['patientsAhead'],
            3,
        )

        # First call-next calls GEN-005 (older EMERGENCY), moving GEN-006 to 3 ahead still?
        # Wait: GEN-005 moves WAITING -> CALLED, so still in front of GEN-006 (3 ahead).
        call_1 = self.client.post(call_next_url, **nurse_headers)
        self.assertEqual(call_1.status_code, 200)
        self.assertEqual(call_1.json()['displayNumber'], 'GEN-005')
        self.assertEqual(
            self.client.post(
                pub_url,
                {'trackingCode': new_token['trackingCode']},
                content_type='application/json',
            ).json()['patientsAhead'],
            3,
        )

        # Second call-next calls GEN-006 -> patientsAhead becomes 0!
        call_2 = self.client.post(call_next_url, **nurse_headers)
        self.assertEqual(call_2.status_code, 200)
        self.assertEqual(call_2.json()['displayNumber'], 'GEN-006')
        self.assertEqual(
            self.client.post(
                pub_url,
                {'trackingCode': new_token['trackingCode']},
                content_type='application/json',
            ).json()['patientsAhead'],
            0,
        )

        # Nurse cannot mark IN_CONSULTATION or COMPLETED -> 403
        self.assertEqual(
            self.client.patch(
                patch_new_url,
                {'status': 'IN_CONSULTATION'},
                content_type='application/json',
                **nurse_headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                patch_new_url,
                {'status': 'COMPLETED'},
                content_type='application/json',
                **nurse_headers,
            ).status_code,
            403,
        )

        # Nurse marks TEMPORARILY_UNAVAILABLE -> missedCallCount increments
        miss_res = self.client.patch(
            patch_new_url,
            {'status': 'TEMPORARILY_UNAVAILABLE'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(miss_res.status_code, 200)
        self.assertEqual(miss_res.json()['missedCallCount'], 1)
        self.assertIsNone(
            self.client.post(
                pub_url,
                {'trackingCode': new_token['trackingCode']},
                content_type='application/json',
            ).json()['patientsAhead']
        )

        # Nurse re-queues to WAITING then recalls to CALLED
        requeue_res = self.client.patch(
            patch_new_url,
            {'status': 'WAITING'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(requeue_res.status_code, 200)
        self.assertEqual(requeue_res.json()['status'], 'WAITING')

        recall_res = self.client.patch(
            patch_new_url,
            {'status': 'CALLED'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(recall_res.status_code, 200)
        self.assertEqual(recall_res.json()['status'], 'CALLED')

        # Doctor starts consultation and completes it
        consult_res = self.client.patch(
            patch_new_url,
            {'status': 'IN_CONSULTATION'},
            content_type='application/json',
            **doctor_headers,
        )
        self.assertEqual(consult_res.status_code, 200)
        self.assertEqual(consult_res.json()['status'], 'IN_CONSULTATION')

        complete_res = self.client.patch(
            patch_new_url,
            {'status': 'COMPLETED'},
            content_type='application/json',
            **doctor_headers,
        )
        self.assertEqual(complete_res.status_code, 200)
        self.assertEqual(complete_res.json()['status'], 'COMPLETED')
        self.assertIsNotNone(complete_res.json()['completedAt'])

        # Illegal transitions from COMPLETED -> 409
        self.assertEqual(
            self.client.patch(
                patch_new_url,
                {'status': 'WAITING'},
                content_type='application/json',
                **doctor_headers,
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.patch(
                patch_new_url,
                {'priority': 'URGENT'},
                content_type='application/json',
                **doctor_headers,
            ).status_code,
            409,
        )

        # Nurse cancels GEN-004, then CANCELLED -> CALLED is 409
        gen4 = OpdToken.objects.get(queue=self.queue, display_number='GEN-004')
        patch_gen4_url = reverse('opd-token-update', args=[gen4.id])
        cancel_res = self.client.patch(
            patch_gen4_url,
            {'status': 'CANCELLED'},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(cancel_res.status_code, 200)
        self.assertEqual(cancel_res.json()['status'], 'CANCELLED')

        self.assertEqual(
            self.client.patch(
                patch_gen4_url,
                {'status': 'CALLED'},
                content_type='application/json',
                **nurse_headers,
            ).status_code,
            409,
        )


class OpdServiceDayRolloverTests(TestCase):
    def setUp(self):
        cache.clear()
        self.today = timezone.localdate()
        self.yesterday = self.today - timedelta(days=1)

        self.hospital = Hospital.objects.create(
            code='rollover-h',
            name='Rollover General Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.50'),
            emergency_phone='+91-11-2300-9101',
            avg_opd_wait_mins=15,
        )
        self.queue = OpdQueue.objects.create(
            hospital=self.hospital,
            code='GEN-OPD',
            name='General Medicine OPD',
            last_token_seq=2,
        )

        user_model = get_user_model()
        self.nurse = user_model.objects.create_user(
            username='rollover_nurse',
            password='StrongTestPassword!1',
        )
        StaffProfile.objects.create(
            user=self.nurse,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )
        self.nurse_headers = self._auth_headers('rollover_nurse', 'StrongTestPassword!1')

        # Fictional Day 1 (yesterday) tokens left open after midnight rollover.
        self.day1_called = OpdToken.objects.create(
            queue=self.queue,
            service_date=self.yesterday,
            sequence_number=1,
            display_number='GEN-001',
            tracking_code='CG-DAY1-1111',
            patient_reference='PAT-YDAY-001',
            priority=OpdToken.Priority.NORMAL,
            status=OpdToken.Status.CALLED,
            created_by=self.nurse,
            updated_by=self.nurse,
            called_at=timezone.now() - timedelta(hours=18),
        )
        self.day1_waiting = OpdToken.objects.create(
            queue=self.queue,
            service_date=self.yesterday,
            sequence_number=2,
            display_number='GEN-002',
            tracking_code='CG-DAY1-2222',
            patient_reference='PAT-YDAY-002',
            priority=OpdToken.Priority.NORMAL,
            status=OpdToken.Status.WAITING,
            created_by=self.nurse,
            updated_by=self.nurse,
        )

    def _auth_headers(self, username, password):
        res = self.client.post(
            reverse('auth-login'),
            {'username': username, 'password': password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_first_token_on_day2_resets_to_seq_1_without_colliding_with_day1(self):
        res1 = self.client.post(
            reverse('queue-tokens', args=[self.queue.id]),
            {'patientReference': 'PAT-TDAY-001', 'priority': 'NORMAL'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res1.status_code, 201)
        data1 = res1.json()
        self.assertEqual(data1['displayNumber'], 'GEN-001')
        self.assertEqual(data1['serviceDate'], self.today.isoformat())

        token1 = OpdToken.objects.get(id=data1['id'])
        self.assertEqual(token1.sequence_number, 1)
        self.assertEqual(token1.service_date, self.today)

        self.queue.refresh_from_db()
        self.assertEqual(self.queue.last_token_seq, 1)

        # Second token on Day 2 increments to GEN-002 cleanly.
        res2 = self.client.post(
            reverse('queue-tokens', args=[self.queue.id]),
            {'patientReference': 'PAT-TDAY-002', 'priority': 'NORMAL'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res2.status_code, 201)
        self.assertEqual(res2.json()['displayNumber'], 'GEN-002')
        self.assertEqual(OpdToken.objects.filter(queue=self.queue, service_date=self.yesterday).count(), 2)
        self.assertEqual(OpdToken.objects.filter(queue=self.queue, service_date=self.today).count(), 2)

    def test_day2_queue_counts_list_and_call_next_exclude_day1_leftovers(self):
        # Before issuing any Day 2 token, counts must be 0 and call-next must return 409.
        res_queues = self.client.get(
            reverse('hospital-opd-queues', args=[self.hospital.code]),
            **self.nurse_headers,
        )
        self.assertEqual(res_queues.status_code, 200)
        q_info = res_queues.json()['queues'][0]
        self.assertEqual(res_queues.json()['serviceDate'], self.today.isoformat())
        self.assertEqual(q_info['waitingCount'], 0)
        self.assertEqual(q_info['calledCount'], 0)
        self.assertIsNone(q_info['currentCalledDisplayNumber'])

        res_list = self.client.get(
            reverse('queue-tokens', args=[self.queue.id]),
            **self.nurse_headers,
        )
        self.assertEqual(res_list.status_code, 200)
        self.assertEqual(res_list.json()['serviceDate'], self.today.isoformat())
        self.assertEqual(res_list.json()['tokens'], [])

        res_empty_call = self.client.post(
            reverse('queue-call-next', args=[self.queue.id]),
            **self.nurse_headers,
        )
        self.assertEqual(res_empty_call.status_code, 409)

        # Issue a Day 2 token and call next — Day 2 token is called, Day 1 stays untouched.
        res_issue = self.client.post(
            reverse('queue-tokens', args=[self.queue.id]),
            {'patientReference': 'PAT-TDAY-001', 'priority': 'NORMAL'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res_issue.status_code, 201)
        day2_id = res_issue.json()['id']

        res_call = self.client.post(
            reverse('queue-call-next', args=[self.queue.id]),
            **self.nurse_headers,
        )
        self.assertEqual(res_call.status_code, 200)
        self.assertEqual(res_call.json()['id'], day2_id)

        self.day1_waiting.refresh_from_db()
        self.assertEqual(self.day1_waiting.status, OpdToken.Status.WAITING)

    def test_public_lookup_includes_service_date_and_isolates_patients_ahead_by_day(self):
        res_issue = self.client.post(
            reverse('queue-tokens', args=[self.queue.id]),
            {'patientReference': 'PAT-TDAY-001', 'priority': 'NORMAL'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res_issue.status_code, 201)
        day2_tracking = res_issue.json()['trackingCode']

        # Day 1 waiting token sees only Day 1 called ahead (1), NOT Day 2's token.
        with self.assertNumQueries(2):
            res_day1 = self.client.post(
                reverse('public-token-status'),
                {'trackingCode': self.day1_waiting.tracking_code},
                content_type='application/json',
            )
        self.assertEqual(res_day1.status_code, 200)
        day1_data = res_day1.json()
        self.assertEqual(day1_data['serviceDate'], self.yesterday.isoformat())
        self.assertEqual(day1_data['patientsAhead'], 1)

        # Day 2 waiting token sees 0 ahead — Day 1's CALLED/WAITING tokens are excluded.
        with self.assertNumQueries(2):
            res_day2 = self.client.post(
                reverse('public-token-status'),
                {'trackingCode': day2_tracking},
                content_type='application/json',
            )
        self.assertEqual(res_day2.status_code, 200)
        day2_data = res_day2.json()
        self.assertEqual(day2_data['serviceDate'], self.today.isoformat())
        self.assertEqual(day2_data['patientsAhead'], 0)

    def test_staff_can_close_leftover_day1_token_without_affecting_day2(self):
        res_issue = self.client.post(
            reverse('queue-tokens', args=[self.queue.id]),
            {'patientReference': 'PAT-TDAY-001', 'priority': 'NORMAL'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res_issue.status_code, 201)
        day2_id = res_issue.json()['id']

        res_cancel = self.client.patch(
            reverse('opd-token-update', args=[self.day1_waiting.id]),
            {'status': 'CANCELLED'},
            content_type='application/json',
            **self.nurse_headers,
        )
        self.assertEqual(res_cancel.status_code, 200)
        self.assertEqual(res_cancel.json()['status'], 'CANCELLED')
        self.assertEqual(res_cancel.json()['serviceDate'], self.yesterday.isoformat())

        day2_token = OpdToken.objects.get(id=day2_id)
        self.assertEqual(day2_token.status, OpdToken.Status.WAITING)
        self.assertEqual(day2_token.sequence_number, 1)


class OpdQueueConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.hospital = Hospital.objects.create(
            code='opd-conc-h',
            name='OPD Concurrency Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-8001',
            avg_opd_wait_mins=10,
        )
        self.queue = OpdQueue.objects.create(
            hospital=self.hospital,
            code='GEN-OPD',
            name='General Medicine OPD',
        )
        user_model = get_user_model()
        self.user = user_model.objects.create_user(
            username='opd_conc_nurse',
            password='StrongTestPassword!1',
        )
        self.profile = StaffProfile.objects.create(
            user=self.user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )

    def test_eight_concurrent_issue_calls_produce_unique_sequences(self):
        barrier = threading.Barrier(8)
        lock = threading.Lock()
        issued = []
        errors = []

        def worker(idx):
            try:
                barrier.wait(timeout=10)
                token = issue_opd_token(
                    self.queue.id,
                    patient_reference=f'PAT-CONC-{idx}',
                    priority='NORMAL',
                    user=self.user,
                    profile=self.profile,
                )
                with lock:
                    issued.append(token)
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)
            self.assertFalse(t.is_alive())

        self.assertEqual(errors, [])
        self.assertEqual(len(issued), 8)
        display_numbers = sorted(t['displayNumber'] for t in issued)
        self.assertEqual(
            display_numbers,
            [f'GEN-{i:03d}' for i in range(1, 9)],
        )
        self.queue.refresh_from_db()
        self.assertEqual(self.queue.last_token_seq, 8)

    def test_five_concurrent_call_next_on_three_waiting_tokens(self):
        for i in range(3):
            issue_opd_token(
                self.queue.id,
                patient_reference=f'PAT-WAIT-{i}',
                priority='NORMAL',
                user=self.user,
                profile=self.profile,
            )

        barrier = threading.Barrier(5)
        lock = threading.Lock()
        winners = []
        conflicts = []
        errors = []

        def worker():
            try:
                barrier.wait(timeout=10)
                token = call_next_opd_token(
                    self.queue.id,
                    user=self.user,
                    profile=self.profile,
                )
                with lock:
                    winners.append(token['displayNumber'])
            except QueueConflictError:
                with lock:
                    conflicts.append(1)
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)
            self.assertFalse(t.is_alive())

        self.assertEqual(errors, [])
        self.assertEqual(len(winners), 3)
        self.assertEqual(len(set(winners)), 3)
        self.assertEqual(len(conflicts), 2)

    def test_concurrent_call_next_and_emergency_escalation_no_deadlock(self):
        first = issue_opd_token(
            self.queue.id,
            patient_reference='PAT-FIRST',
            priority='NORMAL',
            user=self.user,
            profile=self.profile,
        )
        second = issue_opd_token(
            self.queue.id,
            patient_reference='PAT-SECOND',
            priority='NORMAL',
            user=self.user,
            profile=self.profile,
        )

        barrier = threading.Barrier(2)
        lock = threading.Lock()
        outcomes = {}
        errors = []

        def run_call_next():
            try:
                barrier.wait(timeout=10)
                result = call_next_opd_token(
                    self.queue.id,
                    user=self.user,
                    profile=self.profile,
                )
                with lock:
                    outcomes['called'] = result
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        def run_escalate():
            try:
                barrier.wait(timeout=10)
                result = update_opd_token(
                    second['id'],
                    priority='EMERGENCY',
                    user=self.user,
                    profile=self.profile,
                )
                with lock:
                    outcomes['escalated'] = result
            except QueueConflictError as exc:
                # Valid serialized outcome if call_next picked second first.
                with lock:
                    outcomes['escalate_conflict'] = str(exc)
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        t1 = threading.Thread(target=run_call_next)
        t2 = threading.Thread(target=run_escalate)
        t1.start()
        t2.start()
        t1.join(timeout=20)
        t2.join(timeout=20)
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())

        self.assertEqual(errors, [])
        self.assertIn('called', outcomes)
        called_display = outcomes['called']['displayNumber']
        if 'escalated' in outcomes:
            # Either escalation won the lock first (called second) or call_next won first (called first).
            self.assertIn(called_display, {first['displayNumber'], second['displayNumber']})
            refreshed_second = OpdToken.objects.get(id=second['id'])
            self.assertEqual(refreshed_second.priority, OpdToken.Priority.EMERGENCY)
        else:
            self.assertEqual(called_display, second['displayNumber'])


class BedLifecycleAPITests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.public_url = reverse('city-availability')
        self.admissions_url = reverse('create-admission')
        self.demo_password = TEST_PASSWORD

        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.icu_bed = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).order_by('bed_number').first()
        self.seeded_occupied_bed = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.OCCUPIED,
        ).order_by('bed_number').first()

        user_model = get_user_model()
        self.doctor_hosp1 = user_model.objects.create_user(
            username='lc_doctor_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.doctor_hosp1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )
        self.admin_hosp1 = user_model.objects.create_user(
            username='lc_admin_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.admin_hosp1,
            role=StaffProfile.Role.HOSPITAL_ADMIN,
            hospital=self.hosp1,
        )
        self.pharmacy_hosp1 = user_model.objects.create_user(
            username='lc_pharmacy_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.pharmacy_hosp1,
            role=StaffProfile.Role.PHARMACY_MANAGER,
            hospital=self.hosp1,
        )

    def _auth(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def _hosp1_icu_available(self):
        res = self.client.get(self.public_url)
        self.assertEqual(res.status_code, 200)
        hosp1 = next(h for h in res.json()['hospitals'] if h['id'] == 'hosp-001')
        return hosp1['beds']['icu']['available']

    def test_release_hold_permissions_active_admin_and_expired(self):
        nurse_h = self._auth('nurse_hosp001')
        doctor_h = self._auth('lc_doctor_hosp001')
        admin_h = self._auth('lc_admin_hosp001')

        hold_url = reverse('bed-hold', args=[self.icu_bed.id])
        release_url = reverse('bed-release-hold', args=[self.icu_bed.id])

        # Releasing an AVAILABLE bed -> 409 Conflict
        self.assertEqual(self.client.post(release_url, **nurse_h).status_code, 409)

        # Nurse holds bed (6 -> 5 public ICU)
        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        self.assertEqual(self._hosp1_icu_available(), 5)

        # Another clinician in same hospital cannot release active hold -> 403
        self.assertEqual(self.client.post(release_url, **doctor_h).status_code, 403)

        # Owner can release active hold (5 -> 6 public ICU)
        owner_release = self.client.post(release_url, **nurse_h)
        self.assertEqual(owner_release.status_code, 200)
        self.assertEqual(owner_release.json()['status'], Bed.BedStatus.AVAILABLE)
        self.assertIsNone(owner_release.json()['heldBy'])
        self.assertEqual(self._hosp1_icu_available(), 6)

        # HOSPITAL_ADMIN can override and release another clinician's active hold
        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        admin_release = self.client.post(release_url, **admin_h)
        self.assertEqual(admin_release.status_code, 200)
        self.assertEqual(admin_release.json()['status'], Bed.BedStatus.AVAILABLE)

        # Expired hold can be released by another clinician in the same hospital
        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        self.icu_bed.refresh_from_db()
        self.icu_bed.hold_expires_at = timezone.now() - timedelta(minutes=1)
        self.icu_bed.save(update_fields=['hold_expires_at'])
        exp_release = self.client.post(release_url, **doctor_h)
        self.assertEqual(exp_release.status_code, 200)
        self.assertEqual(exp_release.json()['status'], Bed.BedStatus.AVAILABLE)

    def test_full_lifecycle_public_counts_and_retry_conflict(self):
        nurse_h = self._auth('nurse_hosp001')
        doctor_h = self._auth('lc_doctor_hosp001')
        admin_h = self._auth('lc_admin_hosp001')

        hold_url = reverse('bed-hold', args=[self.icu_bed.id])
        discharge_url = reverse('bed-discharge', args=[self.icu_bed.id])
        ready_url = reverse('bed-mark-ready', args=[self.icu_bed.id])

        self.assertEqual(self._hosp1_icu_available(), 6)

        # AVAILABLE -> HELD (6 -> 5)
        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        self.assertEqual(self._hosp1_icu_available(), 5)

        # HELD -> OCCUPIED (stays 5)
        admit_res = self.client.post(
            self.admissions_url,
            {
                'bedId': str(self.icu_bed.id),
                'patientReference': 'PAT-LC-001',
            },
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='lc-admit-001',
            **nurse_h,
        )
        self.assertEqual(admit_res.status_code, 201)
        adm_id = admit_res.json()['id']
        self.assertEqual(self._hosp1_icu_available(), 5)

        # Partial UniqueConstraint prevents a second ACTIVE admission on the same bed
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Admission.objects.create(
                    hospital=self.hosp1,
                    bed=self.icu_bed,
                    admitted_by=self.doctor_hosp1,
                    patient_reference='PAT-LC-DUP',
                    status=Admission.Status.ACTIVE,
                    idempotency_key='lc-admit-dup',
                )

        # Cannot skip CLEANING -> 409 Conflict
        skip_res = self.client.post(
            ready_url,
            {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(skip_res.status_code, 409)

        # OCCUPIED -> CLEANING (still excluded from public ICU count = 5)
        dis_payload = {
            'expectedBedVersion': admit_res.json()['bedVersion'],
            'admissionId': adm_id,
        }
        dis_res = self.client.post(
            discharge_url,
            dis_payload,
            content_type='application/json',
            **doctor_h,
        )
        self.assertEqual(dis_res.status_code, 200)
        self.assertEqual(dis_res.json()['status'], Bed.BedStatus.CLEANING)
        self.assertEqual(dis_res.json()['dischargedAdmissionIds'], [adm_id])
        self.assertEqual(self._hosp1_icu_available(), 5)

        adm = Admission.objects.get(id=adm_id)
        self.assertEqual(adm.status, Admission.Status.DISCHARGED)
        self.assertIsNotNone(adm.discharged_at)
        self.assertEqual(adm.discharged_by_id, self.doctor_hosp1.id)

        # Retried discharge after commit -> 409 Conflict (prevents double-discharge)
        retry_dis = self.client.post(
            discharge_url,
            dis_payload,
            content_type='application/json',
            **doctor_h,
        )
        self.assertEqual(retry_dis.status_code, 409)

        # mark-ready: DOCTOR -> 403
        self.assertEqual(
            self.client.post(
                ready_url,
                {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
                content_type='application/json',
                **doctor_h,
            ).status_code,
            403,
        )

        # mark-ready: missing / false / non-bool attestation flags -> 400
        for bad_body in (
            {},
            {'cleaningConfirmed': True, 'staffAndEquipmentReady': False},
            {'cleaningConfirmed': 'true', 'staffAndEquipmentReady': True},
        ):
            bad_res = self.client.post(
                ready_url,
                bad_body,
                content_type='application/json',
                **nurse_h,
            )
            self.assertEqual(bad_res.status_code, 400)

        # CLEANING -> AVAILABLE via HOSPITAL_ADMIN or TRIAGE_NURSE (5 -> 6 public ICU)
        ready_res = self.client.post(
            ready_url,
            {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
            content_type='application/json',
            **admin_h,
        )
        self.assertEqual(ready_res.status_code, 200)
        self.assertEqual(ready_res.json()['status'], Bed.BedStatus.AVAILABLE)
        self.assertEqual(self._hosp1_icu_available(), 6)

    def test_discharge_without_active_admission_succeeds_cleanly(self):
        nurse_h = self._auth('nurse_hosp001')
        discharge_url = reverse('bed-discharge', args=[self.seeded_occupied_bed.id])

        # Missing explicit confirmation on unlinked occupied bed -> 400
        missing_confirm = self.client.post(
            discharge_url,
            {
                'expectedBedVersion': self.seeded_occupied_bed.version,
                'admissionId': None,
            },
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(missing_confirm.status_code, 400)

        # Explicit confirmation succeeds cleanly
        res = self.client.post(
            discharge_url,
            {
                'expectedBedVersion': self.seeded_occupied_bed.version,
                'admissionId': None,
                'noActiveAdmissionConfirmed': True,
            },
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['status'], Bed.BedStatus.CLEANING)
        self.assertEqual(res.json()['dischargedAdmissionIds'], [])

    def test_cross_hospital_and_unauthorized_roles_return_403(self):
        release_url = reverse('bed-release-hold', args=[self.icu_bed.id])
        discharge_url = reverse('bed-discharge', args=[self.icu_bed.id])
        ready_url = reverse('bed-mark-ready', args=[self.icu_bed.id])

        for username in ('nurse_hosp002', 'city_admin', 'lc_pharmacy_hosp001'):
            headers = self._auth(username)
            self.assertEqual(self.client.post(release_url, **headers).status_code, 403)
            self.assertEqual(self.client.post(discharge_url, **headers).status_code, 403)
            self.assertEqual(
                self.client.post(
                    ready_url,
                    {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
                    content_type='application/json',
                    **headers,
                ).status_code,
                403,
            )


class BedLifecycleConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.hospital = Hospital.objects.create(
            code='lc-conc-h',
            name='Lifecycle Concurrency Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-8801',
            avg_opd_wait_mins=10,
        )
        self.ward = Ward.objects.create(
            hospital=self.hospital,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        self.bed = Bed.objects.create(
            ward=self.ward,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )
        user_model = get_user_model()
        self.nurse = user_model.objects.create_user(
            username='lc_conc_nurse',
            password='StrongTestPassword!1',
        )
        self.profile = StaffProfile.objects.create(
            user=self.nurse,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )

    def test_concurrent_release_hold_vs_admit_only_one_wins_or_clean_order(self):
        hold_bed(bed_id=self.bed.id, user=self.nurse, profile=self.profile)

        barrier = threading.Barrier(2)
        lock = threading.Lock()
        outcomes = {}
        errors = []

        def run_release():
            try:
                barrier.wait(timeout=10)
                release_bed_hold(
                    bed_id=self.bed.id,
                    user=self.nurse,
                    profile=self.profile,
                )
                with lock:
                    outcomes['release'] = 'ok'
            except BedConflictError:
                with lock:
                    outcomes['release'] = 'conflict'
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        def run_admit():
            try:
                barrier.wait(timeout=10)
                admit_patient(
                    bed_id=self.bed.id,
                    patient_reference='PAT-RACE-001',
                    idempotency_key='race-rel-admit-001',
                    user=self.nurse,
                    profile=self.profile,
                )
                with lock:
                    outcomes['admit'] = 'ok'
            except BedConflictError:
                with lock:
                    outcomes['admit'] = 'conflict'
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        t1 = threading.Thread(target=run_release)
        t2 = threading.Thread(target=run_admit)
        t1.start()
        t2.start()
        t1.join(timeout=20)
        t2.join(timeout=20)
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())

        self.assertEqual(errors, [])
        self.bed.refresh_from_db()
        if outcomes.get('admit') == 'ok' and outcomes.get('release') == 'conflict':
            self.assertEqual(self.bed.status, Bed.BedStatus.OCCUPIED)
            self.assertEqual(Admission.objects.filter(bed=self.bed, status='ACTIVE').count(), 1)
        elif outcomes.get('release') == 'ok' and outcomes.get('admit') == 'ok':
            # Serialized: release finished first (HELD->AVAILABLE), then admit succeeded (AVAILABLE->OCCUPIED).
            self.assertEqual(self.bed.status, Bed.BedStatus.OCCUPIED)
            self.assertEqual(Admission.objects.filter(bed=self.bed, status='ACTIVE').count(), 1)
        else:
            self.fail(f'Unexpected concurrent outcome: {outcomes}')

    def test_five_concurrent_discharge_calls_only_one_wins(self):
        adm, _ = admit_patient(
            bed_id=self.bed.id,
            patient_reference='PAT-DIS-CONC',
            idempotency_key='race-dis-001',
            user=self.nurse,
            profile=self.profile,
        )
        self.bed.refresh_from_db()
        expected_version = self.bed.version

        barrier = threading.Barrier(5)
        lock = threading.Lock()
        successes = []
        conflicts = []
        errors = []

        def worker():
            try:
                barrier.wait(timeout=10)
                discharge_bed(
                    bed_id=self.bed.id,
                    user=self.nurse,
                    profile=self.profile,
                    expected_bed_version=expected_version,
                    admission_id=adm.id,
                )
                with lock:
                    successes.append(1)
            except BedConflictError:
                with lock:
                    conflicts.append(1)
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)
            self.assertFalse(t.is_alive())

        self.assertEqual(errors, [])
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(conflicts), 4)

        self.bed.refresh_from_db()
        self.assertEqual(self.bed.status, Bed.BedStatus.CLEANING)
        adm = Admission.objects.get(bed=self.bed)
        self.assertEqual(adm.status, Admission.Status.DISCHARGED)
        self.assertIsNotNone(adm.discharged_at)
        self.assertEqual(adm.discharged_by_id, self.nurse.id)


class CorsPreflightTests(TestCase):
    def test_cors_preflight_allows_idempotency_key_header(self):
        res = self.client.options(
            reverse('create-admission'),
            HTTP_ORIGIN='http://localhost:5174',
            HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST',
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS='authorization, content-type, idempotency-key',
        )
        self.assertEqual(res.status_code, 200)
        allow_headers = res.headers.get('Access-Control-Allow-Headers', '').lower()
        self.assertIn('idempotency-key', allow_headers)
        self.assertEqual(
            res.headers.get('Access-Control-Allow-Origin'),
            'http://localhost:5174',
        )


class AuditTrailTests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.demo_password = TEST_PASSWORD
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.hosp2 = Hospital.objects.get(code='hosp-002')
        self.icu_bed = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).order_by('bed_number').first()
        self.queue = OpdQueue.objects.get(hospital=self.hosp1, code='GEN-OPD')

        user_model = get_user_model()
        self.admin_hosp1 = user_model.objects.create_user(
            username='audit_admin_hosp001',
            password=self.demo_password,
        )
        self.admin_hosp1_profile = StaffProfile.objects.create(
            user=self.admin_hosp1,
            role=StaffProfile.Role.HOSPITAL_ADMIN,
            hospital=self.hosp1,
        )
        self.admin_hosp2 = user_model.objects.create_user(
            username='audit_admin_hosp002',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.admin_hosp2,
            role=StaffProfile.Role.HOSPITAL_ADMIN,
            hospital=self.hosp2,
        )
        self.doctor_hosp1 = user_model.objects.create_user(
            username='audit_doctor_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.doctor_hosp1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )
        self.pharmacy_hosp1 = user_model.objects.create_user(
            username='audit_pharmacy_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.pharmacy_hosp1,
            role=StaffProfile.Role.PHARMACY_MANAGER,
            hospital=self.hosp1,
        )

    def tearDown(self):
        cache.clear()

    def _login_and_header(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        token = res.json()['access']
        return {'HTTP_AUTHORIZATION': f'Bearer {token}'}, token

    def test_full_audit_coverage_and_zero_sensitive_data(self):
        # Failed login (must never store submitted password)
        bad_login = self.client.post(
            self.login_url,
            {'username': 'ghost_user', 'password': 'TopSecretPassword!99'},
            content_type='application/json',
        )
        self.assertEqual(bad_login.status_code, 401)

        nurse_h, nurse_jwt = self._login_and_header('nurse_hosp001')
        admin_h, _ = self._login_and_header('audit_admin_hosp001')

        # Bed lifecycle: hold -> release -> hold -> admit -> discharge -> mark-ready
        hold_url = reverse('bed-hold', args=[self.icu_bed.id])
        release_url = reverse('bed-release-hold', args=[self.icu_bed.id])
        discharge_url = reverse('bed-discharge', args=[self.icu_bed.id])
        ready_url = reverse('bed-mark-ready', args=[self.icu_bed.id])

        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        self.assertEqual(self.client.post(release_url, **nurse_h).status_code, 200)
        self.assertEqual(self.client.post(hold_url, **nurse_h).status_code, 200)
        admit_res = self.client.post(
            reverse('create-admission'),
            {'bedId': str(self.icu_bed.id), 'patientReference': 'PAT-PRIVATE-888'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='audit-adm-001',
            **nurse_h,
        )
        self.assertEqual(admit_res.status_code, 201)
        adm_data = admit_res.json()
        self.assertEqual(
            self.client.post(
                discharge_url,
                {
                    'expectedBedVersion': adm_data['bedVersion'],
                    'admissionId': adm_data['id'],
                },
                content_type='application/json',
                **nurse_h,
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                ready_url,
                {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
                content_type='application/json',
                **nurse_h,
            ).status_code,
            200,
        )

        # OPD lifecycle: create queue -> issue -> escalate -> call-next
        q_res = self.client.post(
            reverse('hospital-opd-queues', args=['hosp-001']),
            {'code': 'EYE-OPD', 'name': 'Ophthalmology OPD'},
            content_type='application/json',
            **admin_h,
        )
        self.assertEqual(q_res.status_code, 201)
        eye_queue_id = q_res.json()['id']

        tok_res = self.client.post(
            reverse('queue-tokens', args=[eye_queue_id]),
            {'patientReference': 'PAT-EYE-SECRET', 'priority': 'NORMAL'},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(tok_res.status_code, 201)
        issued_tok = tok_res.json()

        upd_res = self.client.patch(
            reverse('opd-token-update', args=[issued_tok['id']]),
            {'priority': 'EMERGENCY'},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(upd_res.status_code, 200)

        call_res = self.client.post(
            reverse('queue-call-next', args=[eye_queue_id]),
            **nurse_h,
        )
        self.assertEqual(call_res.status_code, 200)

        actions_recorded = set(
            AuditEvent.objects.values_list('action', flat=True)
        )
        expected_actions = {
            AuditEvent.Action.LOGIN_FAILED,
            AuditEvent.Action.LOGIN_SUCCESS,
            AuditEvent.Action.BED_HELD,
            AuditEvent.Action.BED_HOLD_RELEASED,
            AuditEvent.Action.PATIENT_ADMITTED,
            AuditEvent.Action.BED_DISCHARGED,
            AuditEvent.Action.BED_MARKED_READY,
            AuditEvent.Action.OPD_QUEUE_CREATED,
            AuditEvent.Action.OPD_TOKEN_ISSUED,
            AuditEvent.Action.OPD_TOKEN_UPDATED,
            AuditEvent.Action.OPD_TOKEN_CALLED,
        }
        self.assertTrue(expected_actions.issubset(actions_recorded))

        # Forbidden keys are stripped by sanitize_audit_metadata
        custom_event = record_audit_event(
            action=AuditEvent.Action.BED_HELD,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=self.hosp1,
            metadata={
                'bedNumber': 'ICU-999',
                'password': 'nope',
                'Authorization': 'Bearer secret',
                'tracking_code': issued_tok['trackingCode'],
                'patient_reference': 'PAT-NOPE',
            },
        )
        self.assertEqual(custom_event.metadata, {'bedNumber': 'ICU-999'})

        # Verify /audit-events JSON never leaks secrets, JWTs, tracking codes, or patient refs
        audit_res = self.client.get(
            reverse('hospital-audit-events', args=['hosp-001']),
            **admin_h,
        )
        self.assertEqual(audit_res.status_code, 200)
        body_text = audit_res.content.decode('utf-8')
        for secret in (
            'TopSecretPassword!99',
            self.demo_password,
            nurse_jwt,
            'PAT-PRIVATE-888',
            'PAT-EYE-SECRET',
            issued_tok['trackingCode'],
        ):
            self.assertNotIn(secret, body_text)

        # System events with hospital=None (LOGIN_FAILED) must NOT appear in hospital audit API
        for event in audit_res.json()['events']:
            self.assertEqual(event['hospitalCode'], 'hosp-001')

        # Filtering and limit validation
        filtered = self.client.get(
            reverse('hospital-audit-events', args=['hosp-001']),
            {'action': 'BED_HELD', 'outcome': 'SUCCESS', 'limit': '2'},
            **admin_h,
        )
        self.assertEqual(filtered.status_code, 200)
        self.assertLessEqual(filtered.json()['count'], 2)
        for event in filtered.json()['events']:
            self.assertEqual(event['action'], 'BED_HELD')
            self.assertEqual(event['outcome'], 'SUCCESS')

        bad_filter = self.client.get(
            reverse('hospital-audit-events', args=['hosp-001']),
            {'limit': '999'},
            **admin_h,
        )
        self.assertEqual(bad_filter.status_code, 400)

    def test_audit_write_failure_rolls_back_mutation_but_preserves_401_403(self):
        nurse_h, _ = self._login_and_header('nurse_hosp001')
        nurse_profile = StaffProfile.objects.get(user__username='nurse_hosp001')

        # Operational mutation failure rolls back bed state change completely
        with patch(
            'core.services.AuditEvent.objects.create',
            side_effect=DatabaseError('simulated audit disk full'),
        ):
            with self.assertRaises(DatabaseError):
                hold_bed(
                    bed_id=self.icu_bed.id,
                    user=nurse_profile.user,
                    profile=nurse_profile,
                )

        self.icu_bed.refresh_from_db()
        self.assertEqual(self.icu_bed.status, Bed.BedStatus.AVAILABLE)
        self.assertEqual(
            AuditEvent.objects.filter(action=AuditEvent.Action.BED_HELD).count(),
            0,
        )

        # Security audit write failure still returns 401 and 403 cleanly
        with patch(
            'core.services.AuditEvent.objects.create',
            side_effect=DatabaseError('simulated audit outage'),
        ):
            with self.assertLogs('core.services', level='ERROR'):
                failed_login = self.client.post(
                    self.login_url,
                    {'username': 'bad', 'password': 'bad'},
                    content_type='application/json',
                )
            self.assertEqual(failed_login.status_code, 401)

            with self.assertLogs('core.services', level='ERROR'):
                denied_res = self.client.get(
                    reverse('hospital-audit-events', args=['hosp-001']),
                    **nurse_h,
                )
            self.assertEqual(denied_res.status_code, 403)

    def test_audit_api_rbac_and_logs_access_denied(self):
        audit_url = reverse('hospital-audit-events', args=['hosp-001'])
        for username in (
            'nurse_hosp001',
            'audit_doctor_hosp001',
            'audit_pharmacy_hosp001',
            'city_admin',
            'audit_admin_hosp002',
        ):
            headers, _ = self._login_and_header(username)
            res = self.client.get(audit_url, **headers)
            self.assertEqual(res.status_code, 403, f'{username} should get 403')

        denied_usernames = set(
            AuditEvent.objects.filter(action=AuditEvent.Action.ACCESS_DENIED)
            .values_list('actor_username', flat=True)
        )
        self.assertTrue(
            {
                'nurse_hosp001',
                'audit_doctor_hosp001',
                'audit_pharmacy_hosp001',
                'city_admin',
                'audit_admin_hosp002',
            }.issubset(denied_usernames)
        )

    def test_audit_event_is_append_only_in_app_layer_and_admin(self):
        event = record_audit_event(
            action=AuditEvent.Action.BED_HELD,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=self.hosp1,
            actor=self.admin_hosp1,
            profile=self.admin_hosp1_profile,
        )

        event.reason_code = 'TAMPERED'
        with self.assertRaises(ValueError):
            event.save()

        with self.assertRaises(ValueError):
            event.delete()

        with self.assertRaises(ValueError):
            AuditEvent.objects.filter(id=event.id).update(reason_code='TAMPERED')

        with self.assertRaises(ValueError):
            AuditEvent.objects.filter(id=event.id).delete()

        rf = RequestFactory()
        req = rf.get('/admin/core/auditevent/')
        req.user = self.admin_hosp1
        model_admin = admin.site._registry[AuditEvent]
        self.assertFalse(model_admin.has_add_permission(req))
        self.assertFalse(model_admin.has_change_permission(req, event))
        self.assertFalse(model_admin.has_delete_permission(req, event))
        self.assertIsNone(model_admin.actions)


class StaleDischargeProtectionTests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.admissions_url = reverse('create-admission')
        self.demo_password = TEST_PASSWORD
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.icu_bed = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.AVAILABLE,
        ).order_by('bed_number').first()

    def tearDown(self):
        cache.clear()

    def _auth(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_replayed_discharge_for_patient_a_does_not_discharge_patient_b(self):
        nurse_h = self._auth('nurse_hosp001')
        discharge_url = reverse('bed-discharge', args=[self.icu_bed.id])
        ready_url = reverse('bed-mark-ready', args=[self.icu_bed.id])

        # Admit Patient A
        adm_a_res = self.client.post(
            self.admissions_url,
            {'bedId': str(self.icu_bed.id), 'patientReference': 'PAT-A-SIM'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='stale-dis-a',
            **nurse_h,
        )
        self.assertEqual(adm_a_res.status_code, 201)
        adm_a = adm_a_res.json()
        stale_payload = {
            'expectedBedVersion': adm_a['bedVersion'],
            'admissionId': adm_a['id'],
        }

        # Discharge Patient A properly
        dis_a = self.client.post(
            discharge_url,
            stale_payload,
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(dis_a.status_code, 200)

        # Mark bed ready
        ready_res = self.client.post(
            ready_url,
            {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(ready_res.status_code, 200)

        # Admit Patient B into the SAME bed
        adm_b_res = self.client.post(
            self.admissions_url,
            {'bedId': str(self.icu_bed.id), 'patientReference': 'PAT-B-SIM'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='stale-dis-b',
            **nurse_h,
        )
        self.assertEqual(adm_b_res.status_code, 201)
        adm_b = adm_b_res.json()
        discharged_audit_count_before = AuditEvent.objects.filter(
            action=AuditEvent.Action.BED_DISCHARGED,
            outcome=AuditEvent.Outcome.SUCCESS,
            target_id=str(self.icu_bed.id),
        ).count()

        # Replay Patient A's original discharge request -> MUST be 409 Conflict!
        replay_res = self.client.post(
            discharge_url,
            stale_payload,
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(replay_res.status_code, 409)

        # Patient B must stay ACTIVE, bed stays OCCUPIED, and NO extra BED_DISCHARGED audit row
        self.icu_bed.refresh_from_db()
        self.assertEqual(self.icu_bed.status, Bed.BedStatus.OCCUPIED)
        self.assertEqual(self.icu_bed.version, adm_b['bedVersion'])
        adm_b_row = Admission.objects.get(id=adm_b['id'])
        self.assertEqual(adm_b_row.status, Admission.Status.ACTIVE)
        self.assertIsNone(adm_b_row.discharged_at)
        self.assertEqual(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.BED_DISCHARGED,
                outcome=AuditEvent.Outcome.SUCCESS,
                target_id=str(self.icu_bed.id),
            ).count(),
            discharged_audit_count_before,
        )

    def test_discharge_precondition_validation_and_mismatch_matrix(self):
        nurse_h = self._auth('nurse_hosp001')
        beds_url = reverse('hospital-beds', args=['hosp-001'])

        # Admit Patient A and verify GET /beds exposes activeAdmissionId
        adm_res = self.client.post(
            self.admissions_url,
            {'bedId': str(self.icu_bed.id), 'patientReference': 'PAT-MATRIX-A'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='matrix-adm-a',
            **nurse_h,
        )
        self.assertEqual(adm_res.status_code, 201)
        adm_a = adm_res.json()

        beds_res = self.client.get(beds_url, **nurse_h)
        listed_bed = next(
            b for b in beds_res.json()['beds'] if b['id'] == str(self.icu_bed.id)
        )
        self.assertEqual(listed_bed['activeAdmissionId'], adm_a['id'])

        discharge_url = reverse('bed-discharge', args=[self.icu_bed.id])
        before_audits = AuditEvent.objects.filter(
            action=AuditEvent.Action.BED_DISCHARGED,
            outcome=AuditEvent.Outcome.SUCCESS,
        ).count()

        # Missing / invalid expectedBedVersion -> 400
        for bad_ver in (None, 0, -1, True, '2'):
            body = {'admissionId': adm_a['id']}
            if bad_ver is not None:
                body['expectedBedVersion'] = bad_ver
            res = self.client.post(
                discharge_url, body, content_type='application/json', **nurse_h
            )
            self.assertEqual(res.status_code, 400)

        # Missing admissionId when active admission exists -> 400
        res_no_adm = self.client.post(
            discharge_url,
            {'expectedBedVersion': adm_a['bedVersion']},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(res_no_adm.status_code, 400)

        # Stale expectedBedVersion -> 409
        res_stale_ver = self.client.post(
            discharge_url,
            {
                'expectedBedVersion': adm_a['bedVersion'] + 1,
                'admissionId': adm_a['id'],
            },
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(res_stale_ver.status_code, 409)

        # Mismatched admissionId -> 409
        res_wrong_adm = self.client.post(
            discharge_url,
            {
                'expectedBedVersion': adm_a['bedVersion'],
                'admissionId': '00000000-0000-0000-0000-000000000099',
            },
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(res_wrong_adm.status_code, 409)

        # Non-null admissionId on a simulated OCCUPIED bed with NO linked admission -> 409
        seeded_occ = Bed.objects.filter(
            ward__hospital=self.hosp1,
            ward__ward_type=Ward.WardType.ICU,
            status=Bed.BedStatus.OCCUPIED,
        ).exclude(id=self.icu_bed.id).first()
        res_phantom_adm = self.client.post(
            reverse('bed-discharge', args=[seeded_occ.id]),
            {
                'expectedBedVersion': seeded_occ.version,
                'admissionId': adm_a['id'],
            },
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(res_phantom_adm.status_code, 409)

        # Zero false BED_DISCHARGED audit rows written across all rejections
        self.assertEqual(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.BED_DISCHARGED,
                outcome=AuditEvent.Outcome.SUCCESS,
            ).count(),
            before_audits,
        )


class IdempotencyMismatchAPITests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.admissions_url = reverse('create-admission')
        self.demo_password = TEST_PASSWORD
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        icu_beds = list(
            Bed.objects.filter(
                ward__hospital=self.hosp1,
                ward__ward_type=Ward.WardType.ICU,
                status=Bed.BedStatus.AVAILABLE,
            ).order_by('bed_number')[:2]
        )
        self.bed_1, self.bed_2 = icu_beds

    def tearDown(self):
        cache.clear()

    def _auth(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_same_key_mismatch_rejected_and_exact_normalized_retry_succeeds(self):
        nurse_h = self._auth('nurse_hosp001')

        first = self.client.post(
            self.admissions_url,
            {'bedId': str(self.bed_1.id), 'patientReference': 'PAT-DEMO-A'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='key-1',
            **nurse_h,
        )
        self.assertEqual(first.status_code, 201)
        orig_id = first.json()['id']

        admit_audits_before = AuditEvent.objects.filter(
            action=AuditEvent.Action.PATIENT_ADMITTED,
            outcome=AuditEvent.Outcome.SUCCESS,
        ).count()

        # Same key + changed patientReference -> 409 Conflict
        diff_patient = self.client.post(
            self.admissions_url,
            {'bedId': str(self.bed_1.id), 'patientReference': 'PAT-DEMO-B'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='key-1',
            **nurse_h,
        )
        self.assertEqual(diff_patient.status_code, 409)

        # Same key + changed bedId -> 409 Conflict
        diff_bed = self.client.post(
            self.admissions_url,
            {'bedId': str(self.bed_2.id), 'patientReference': 'PAT-DEMO-A'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='key-1',
            **nurse_h,
        )
        self.assertEqual(diff_bed.status_code, 409)

        # Zero false PATIENT_ADMITTED audit rows from rejected mismatches
        self.assertEqual(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.PATIENT_ADMITTED,
                outcome=AuditEvent.Outcome.SUCCESS,
            ).count(),
            admit_audits_before,
        )

        # Same key + exact same normalized bedId & patientReference (extra whitespace) -> 200 OK
        retry = self.client.post(
            self.admissions_url,
            {'bedId': str(self.bed_1.id), 'patientReference': '  PAT-DEMO-A  '},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='key-1',
            **nurse_h,
        )
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()['id'], orig_id)

        # Cross-hospital replay of the same key -> 403 Forbidden (never leaks hosp-001 admission)
        other_nurse_h = self._auth('nurse_hosp002')
        cross_hosp = self.client.post(
            self.admissions_url,
            {'bedId': str(self.bed_1.id), 'patientReference': 'PAT-DEMO-A'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='key-1',
            **other_nurse_h,
        )
        self.assertEqual(cross_hosp.status_code, 403)


class IdempotencyConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.hospital = Hospital.objects.create(
            code='idem-conc-h',
            name='Idempotency Concurrency Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-8855',
            avg_opd_wait_mins=10,
        )
        self.ward = Ward.objects.create(
            hospital=self.hospital,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        self.bed = Bed.objects.create(
            ward=self.ward,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )
        user_model = get_user_model()
        self.nurse = user_model.objects.create_user(
            username='idem_conc_nurse',
            password='StrongTestPassword!1',
        )
        self.profile = StaffProfile.objects.create(
            user=self.nurse,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )

    def test_two_concurrent_identical_admissions_create_once_and_replay_once(self):
        barrier = threading.Barrier(2)
        lock = threading.Lock()
        results = []
        errors = []

        def worker():
            try:
                barrier.wait(timeout=10)
                admission, created = admit_patient(
                    bed_id=self.bed.id,
                    patient_reference='PAT-SAME-CONC',
                    idempotency_key='same-race-key-001',
                    user=self.nurse,
                    profile=self.profile,
                )
                with lock:
                    results.append((str(admission.id), created))
            except Exception as exc:  # pragma: no cover - captured for assertion
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        t1 = threading.Thread(target=worker)
        t2 = threading.Thread(target=worker)
        t1.start()
        t2.start()
        t1.join(timeout=20)
        t2.join(timeout=20)
        self.assertFalse(t1.is_alive())
        self.assertFalse(t2.is_alive())

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0][0], results[1][0])
        self.assertEqual(sorted(created for _, created in results), [False, True])
        self.assertEqual(Admission.objects.count(), 1)


class PublicVisibilityPauseTests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        self.login_url = reverse('auth-login')
        self.public_url = reverse('city-availability')
        self.vis_url = reverse('hospital-public-visibility', args=['hosp-001'])
        self.beds_url = reverse('hospital-beds', args=['hosp-001'])
        self.demo_password = TEST_PASSWORD
        self.hosp1 = Hospital.objects.get(code='hosp-001')

        user_model = get_user_model()
        self.admin_hosp1 = user_model.objects.create_user(
            username='pv_admin_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.admin_hosp1,
            role=StaffProfile.Role.HOSPITAL_ADMIN,
            hospital=self.hosp1,
        )
        self.doctor_hosp1 = user_model.objects.create_user(
            username='pv_doctor_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.doctor_hosp1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )
        self.pharmacy_hosp1 = user_model.objects.create_user(
            username='pv_pharmacy_hosp001',
            password=self.demo_password,
        )
        StaffProfile.objects.create(
            user=self.pharmacy_hosp1,
            role=StaffProfile.Role.PHARMACY_MANAGER,
            hospital=self.hosp1,
        )

    def tearDown(self):
        cache.clear()

    def _auth(self, username):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_pause_and_resume_with_audit_and_single_public_query(self):
        admin_h = self._auth('pv_admin_hosp001')
        nurse_h = self._auth('nurse_hosp001')

        # Initial /beds response exposes live pause metadata
        initial_beds = self.client.get(self.beds_url, **nurse_h)
        self.assertEqual(initial_beds.status_code, 200)
        self.assertIs(initial_beds.json()['publicStatusPaused'], False)
        self.assertEqual(initial_beds.json()['publicPauseReason'], '')
        self.assertIsNone(initial_beds.json()['publicPausedAt'])

        # Pause by TRIAGE_NURSE with custom notice
        pause_res = self.client.post(
            self.vis_url,
            {'paused': True, 'reason': 'Scheduled bed audit in progress.'},
            content_type='application/json',
            **nurse_h,
        )
        self.assertEqual(pause_res.status_code, 200)
        self.assertIs(pause_res.json()['publicStatusPaused'], True)
        self.assertEqual(
            pause_res.json()['publicPauseReason'],
            'Scheduled bed audit in progress.',
        )
        self.assertIsNotNone(pause_res.json()['publicPausedAt'])

        # Public city-availability preserves assertNumQueries(1) and suppresses counts
        with self.assertNumQueries(1):
            pub_res = self.client.get(self.public_url)
        self.assertEqual(pub_res.status_code, 200)
        hosp1_pub = next(
            h for h in pub_res.json()['hospitals'] if h['id'] == 'hosp-001'
        )
        self.assertIs(hosp1_pub['publicStatusPaused'], True)
        self.assertEqual(hosp1_pub['status'], 'PAUSED')
        self.assertEqual(
            hosp1_pub['publicNotice'],
            'Scheduled bed audit in progress.',
        )
        self.assertIsNotNone(hosp1_pub['publicPausedAt'])
        self.assertEqual(
            hosp1_pub['beds'],
            {
                'icu': {'available': None, 'total': None},
                'hdu': {'available': None, 'total': None},
                'general': {'available': None, 'total': None},
            },
        )

        # Resume by HOSPITAL_ADMIN restores live counts
        resume_res = self.client.post(
            self.vis_url,
            {'paused': False},
            content_type='application/json',
            **admin_h,
        )
        self.assertEqual(resume_res.status_code, 200)
        self.assertIs(resume_res.json()['publicStatusPaused'], False)
        self.assertIsNone(resume_res.json()['publicPausedAt'])

        pub_after = self.client.get(self.public_url)
        hosp1_after = next(
            h for h in pub_after.json()['hospitals'] if h['id'] == 'hosp-001'
        )
        self.assertIs(hosp1_after['publicStatusPaused'], False)
        self.assertEqual(hosp1_after['status'], 'NORMAL')
        self.assertEqual(hosp1_after['beds']['icu'], {'available': 6, 'total': 20})

        # Verify both AuditEvent records persisted
        self.assertEqual(
            AuditEvent.objects.filter(
                hospital=self.hosp1,
                action=AuditEvent.Action.PUBLIC_PORTAL_PAUSED,
                outcome=AuditEvent.Outcome.SUCCESS,
            ).count(),
            1,
        )
        self.assertEqual(
            AuditEvent.objects.filter(
                hospital=self.hosp1,
                action=AuditEvent.Action.PUBLIC_PORTAL_RESUMED,
                outcome=AuditEvent.Outcome.SUCCESS,
            ).count(),
            1,
        )

    def test_invalid_payload_returns_400_and_unauthorized_returns_403_with_audit(self):
        admin_h = self._auth('pv_admin_hosp001')

        for bad_body in ({}, {'paused': 'true'}, {'paused': 1}):
            res = self.client.post(
                self.vis_url,
                bad_body,
                content_type='application/json',
                **admin_h,
            )
            self.assertEqual(res.status_code, 400)

        for username in (
            'pv_doctor_hosp001',
            'pv_pharmacy_hosp001',
            'city_admin',
            'nurse_hosp002',
        ):
            headers = self._auth(username)
            res = self.client.post(
                self.vis_url,
                {'paused': True},
                content_type='application/json',
                **headers,
            )
            self.assertEqual(res.status_code, 403, f'{username} should get 403')

        denied_users = set(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.ACCESS_DENIED,
                hospital=self.hosp1,
            ).values_list('actor_username', flat=True)
        )
        self.assertTrue(
            {
                'pv_doctor_hosp001',
                'pv_pharmacy_hosp001',
                'city_admin',
                'nurse_hosp002',
            }.issubset(denied_users)
        )


class DjangoAdminAuditTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._admin_urlconf_name = '_caregrid_test_admin_enabled_urls'
        mod = types.ModuleType(cls._admin_urlconf_name)
        mod.urlpatterns = build_urlpatterns(True)
        sys.modules[cls._admin_urlconf_name] = mod
        cls._urlconf_override = override_settings(ROOT_URLCONF=cls._admin_urlconf_name)
        cls._urlconf_override.enable()
        clear_url_caches()

    @classmethod
    def tearDownClass(cls):
        cls._urlconf_override.disable()
        sys.modules.pop(cls._admin_urlconf_name, None)
        clear_url_caches()
        super().tearDownClass()

    def setUp(self):
        user_model = get_user_model()
        self.superuser = user_model.objects.create_superuser(
            username='admin_auditor',
            email='admin_auditor@example.test',
            password='StrongAdminPassword!1',
        )
        self.staff_user = user_model.objects.create_user(
            username='admin_target_staff',
            password='StrongStaffPassword!1',
        )
        self.hospital = Hospital.objects.create(
            code='adm-hosp',
            name='Admin Test Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.20'),
            emergency_phone='+91-11-2300-7701',
            avg_opd_wait_mins=15,
        )
        self.ward = Ward.objects.create(
            hospital=self.hospital,
            name='Admin ICU',
            ward_type=Ward.WardType.ICU,
        )
        self.bed = Bed.objects.create(
            ward=self.ward,
            bed_number='ICU-901',
            status=Bed.BedStatus.AVAILABLE,
            version=1,
        )
        self.staff_profile = StaffProfile.objects.create(
            user=self.staff_user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )
        self.queue = OpdQueue.objects.create(
            hospital=self.hospital,
            code='ADM-OPD',
            name='Admin Test OPD',
        )
        self.token = OpdToken.objects.create(
            queue=self.queue,
            service_date=timezone.localdate(),
            sequence_number=1,
            display_number='ADM-001',
            tracking_code='CG-ADMN-9001',
            patient_reference='PAT-ADMIN-SECRET-001',
            priority=OpdToken.Priority.NORMAL,
            status=OpdToken.Status.WAITING,
            created_by=self.staff_user,
            updated_by=self.staff_user,
        )
        self.admission = Admission.objects.create(
            hospital=self.hospital,
            bed=self.bed,
            admitted_by=self.staff_user,
            patient_reference='PAT-ADMIT-SECRET-002',
            status=Admission.Status.ACTIVE,
            idempotency_key='adm-audit-idem-1',
        )
        self.client.force_login(self.superuser)

    def test_admin_edit_bed_and_staff_profile_creates_audit_events(self):
        bed_url = reverse('admin:core_bed_change', args=[self.bed.id])
        bed_res = self.client.post(
            bed_url,
            {
                'ward': str(self.ward.id),
                'bed_number': self.bed.bed_number,
                'status': Bed.BedStatus.CLEANING,
                'held_by': '',
                'hold_expires_at_0': '',
                'hold_expires_at_1': '',
                'version': str(self.bed.version),
            },
        )
        self.assertEqual(bed_res.status_code, 302)

        bed_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            target_type='BED',
            target_id=str(self.bed.id),
        ).first()
        self.assertIsNotNone(bed_event)
        self.assertEqual(bed_event.actor_username, 'admin_auditor')
        self.assertEqual(bed_event.actor_role, 'SUPERUSER')
        self.assertEqual(bed_event.hospital_id, self.hospital.id)
        self.assertEqual(bed_event.metadata.get('adminOperation'), 'update')
        self.assertIn('status', bed_event.metadata.get('changedFields', []))

        staff_url = reverse('admin:core_staffprofile_change', args=[self.staff_profile.id])
        staff_res = self.client.post(
            staff_url,
            {
                'user': str(self.staff_user.id),
                'role': StaffProfile.Role.DOCTOR,
                'hospital': str(self.hospital.id),
            },
        )
        self.assertEqual(staff_res.status_code, 302)

        staff_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            target_type='STAFFPROFILE',
            target_id=str(self.staff_profile.id),
        ).first()
        self.assertIsNotNone(staff_event)
        self.assertEqual(staff_event.actor_username, 'admin_auditor')
        self.assertEqual(staff_event.hospital_id, self.hospital.id)
        self.assertIn('role', staff_event.metadata.get('changedFields', []))

        hosp_url = reverse('admin:core_hospital_change', args=[self.hospital.id])
        hosp_res = self.client.post(
            hosp_url,
            {
                'code': self.hospital.code,
                'name': 'Admin Test Hospital Updated',
                'area': self.hospital.area,
                'city': self.hospital.city,
                'distance_km': str(self.hospital.distance_km),
                'latitude': '',
                'longitude': '',
                'emergency_phone': self.hospital.emergency_phone,
                'avg_opd_wait_mins': '25',
                'is_active': 'on',
                'public_status_paused': '',
                'public_pause_reason': '',
                'public_paused_at_0': '',
                'public_paused_at_1': '',
                'public_paused_by': '',
            },
        )
        self.assertEqual(hosp_res.status_code, 302)

        hosp_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            target_type='HOSPITAL',
            target_id=str(self.hospital.id),
        ).first()
        self.assertIsNotNone(hosp_event)
        self.assertEqual(hosp_event.hospital_id, self.hospital.id)
        self.assertIn('name', hosp_event.metadata.get('changedFields', []))
        self.assertIn('avg_opd_wait_mins', hosp_event.metadata.get('changedFields', []))

    def test_admin_edit_opd_token_and_admission_never_leaks_pii_values(self):
        token_url = reverse('admin:core_opdtoken_change', args=[self.token.id])
        token_res = self.client.post(
            token_url,
            {
                'queue': str(self.queue.id),
                'service_date': self.token.service_date.isoformat(),
                'sequence_number': str(self.token.sequence_number),
                'display_number': self.token.display_number,
                'tracking_code': 'CG-ADMN-9002',
                'patient_reference': 'PAT-ADMIN-NEW-SECRET',
                'priority': str(OpdToken.Priority.URGENT),
                'status': OpdToken.Status.WAITING,
                'missed_call_count': '0',
                'created_by': str(self.staff_user.id),
                'updated_by': str(self.staff_user.id),
                'called_at_0': '',
                'called_at_1': '',
                'completed_at_0': '',
                'completed_at_1': '',
            },
        )
        self.assertEqual(token_res.status_code, 302)

        token_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            target_type='OPDTOKEN',
            target_id=str(self.token.id),
        ).first()
        self.assertIsNotNone(token_event)
        self.assertEqual(token_event.hospital_id, self.hospital.id)
        self.assertIn('patient_reference', token_event.metadata.get('changedFields', []))
        self.assertIn('tracking_code', token_event.metadata.get('changedFields', []))
        token_meta_str = str(token_event.metadata)
        self.assertNotIn('CG-ADMN-9001', token_meta_str)
        self.assertNotIn('CG-ADMN-9002', token_meta_str)
        self.assertNotIn('PAT-ADMIN-SECRET-001', token_meta_str)
        self.assertNotIn('PAT-ADMIN-NEW-SECRET', token_meta_str)

        admission_url = reverse('admin:core_admission_change', args=[self.admission.id])
        adm_res = self.client.post(
            admission_url,
            {
                'hospital': str(self.hospital.id),
                'bed': str(self.bed.id),
                'admitted_by': str(self.staff_user.id),
                'patient_reference': 'PAT-ADMIT-CHANGED-SECRET',
                'status': Admission.Status.DISCHARGED,
                'idempotency_key': self.admission.idempotency_key,
                'discharged_at_0': '',
                'discharged_at_1': '',
                'discharged_by': str(self.superuser.id),
            },
        )
        self.assertEqual(adm_res.status_code, 302)

        adm_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            target_type='ADMISSION',
            target_id=str(self.admission.id),
        ).first()
        self.assertIsNotNone(adm_event)
        self.assertEqual(adm_event.hospital_id, self.hospital.id)
        adm_meta_str = str(adm_event.metadata)
        self.assertNotIn('PAT-ADMIT-SECRET-002', adm_meta_str)
        self.assertNotIn('PAT-ADMIT-CHANGED-SECRET', adm_meta_str)

    def test_admin_single_and_bulk_delete_create_deleted_audit_events(self):
        # Single object delete via /admin/.../delete/
        delete_url = reverse('admin:core_opdtoken_delete', args=[self.token.id])
        del_res = self.client.post(delete_url, {'post': 'yes'})
        self.assertEqual(del_res.status_code, 302)
        self.assertFalse(OpdToken.objects.filter(id=self.token.id).exists())

        del_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_DELETED,
            target_type='OPDTOKEN',
            target_id=str(self.token.id),
        ).first()
        self.assertIsNotNone(del_event)
        self.assertEqual(del_event.actor_username, 'admin_auditor')
        self.assertEqual(del_event.hospital_id, self.hospital.id)
        self.assertEqual(del_event.metadata.get('adminOperation'), 'delete')

        # Bulk delete via changelist action (delete_selected -> delete_queryset)
        token2 = OpdToken.objects.create(
            queue=self.queue,
            service_date=timezone.localdate(),
            sequence_number=2,
            display_number='ADM-002',
            tracking_code='CG-ADMN-9003',
            patient_reference='PAT-ADMIN-BULK-1',
            priority=OpdToken.Priority.NORMAL,
            status=OpdToken.Status.WAITING,
            created_by=self.staff_user,
            updated_by=self.staff_user,
        )
        changelist_url = reverse('admin:core_opdtoken_changelist')
        bulk_res = self.client.post(
            changelist_url,
            {
                'action': 'delete_selected',
                '_selected_action': [str(token2.id)],
                'post': 'yes',
            },
        )
        self.assertEqual(bulk_res.status_code, 302)
        self.assertFalse(OpdToken.objects.filter(id=token2.id).exists())

        bulk_event = AuditEvent.objects.filter(
            action=AuditEvent.Action.ADMIN_RECORD_DELETED,
            target_type='OPDTOKEN',
            target_id=str(token2.id),
        ).first()
        self.assertIsNotNone(bulk_event)
        self.assertEqual(bulk_event.hospital_id, self.hospital.id)
        self.assertEqual(bulk_event.metadata.get('adminOperation'), 'delete')

    def test_admin_save_model_rolls_back_when_audit_write_fails(self):
        bed_url = reverse('admin:core_bed_change', args=[self.bed.id])
        with patch(
            'core.services.AuditEvent.objects.create',
            side_effect=DatabaseError('Simulated audit failure'),
        ):
            with self.assertRaises(DatabaseError):
                self.client.post(
                    bed_url,
                    {
                        'ward': str(self.ward.id),
                        'bed_number': self.bed.bed_number,
                        'status': Bed.BedStatus.CLEANING,
                        'held_by': '',
                        'hold_expires_at_0': '',
                        'hold_expires_at_1': '',
                        'version': str(self.bed.version),
                    },
                )

        self.bed.refresh_from_db()
        self.assertEqual(self.bed.status, Bed.BedStatus.AVAILABLE)
        self.assertFalse(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
                target_type='BED',
                target_id=str(self.bed.id),
            ).exists()
        )

    def test_audit_event_admin_remains_read_only(self):
        event = AuditEvent.objects.create(
            hospital=self.hospital,
            actor=self.superuser,
            actor_username=self.superuser.username,
            actor_role='SUPERUSER',
            action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
            outcome=AuditEvent.Outcome.SUCCESS,
            target_type='BED',
            target_id=str(self.bed.id),
        )
        add_res = self.client.get(reverse('admin:core_auditevent_add'))
        self.assertEqual(add_res.status_code, 403)
        del_res = self.client.get(reverse('admin:core_auditevent_delete', args=[event.id]))
        self.assertEqual(del_res.status_code, 403)
        change_post_res = self.client.post(
            reverse('admin:core_auditevent_change', args=[event.id]),
            {'reason_code': 'TAMPER'},
        )
        self.assertEqual(change_post_res.status_code, 403)


class PublicSignupAndAccessProfileTests(TestCase):
    def setUp(self):
        cache.clear()
        self.signup_url = reverse('auth-signup')
        self.login_url = reverse('auth-login')
        self.refresh_url = reverse('auth-refresh')
        self.me_url = reverse('auth-me')
        self.valid_password = 'SafePublicPassword!928'

        self.hosp1 = Hospital.objects.create(
            code='hosp-001',
            name='City General Hospital',
            area='Central District',
            city='New Delhi',
            distance_km=Decimal('2.40'),
            emergency_phone='+91-11-2300-1001',
            avg_opd_wait_mins=20,
        )
        self.ward1 = Ward.objects.create(
            hospital=self.hosp1,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        self.bed1 = Bed.objects.create(
            ward=self.ward1,
            bed_number='ICU-001',
            status=Bed.BedStatus.AVAILABLE,
        )

    def _signup(self, payload):
        return self.client.post(
            self.signup_url,
            payload,
            content_type='application/json',
        )

    def _login(self, username, password):
        return self.client.post(
            self.login_url,
            {'username': username, 'password': password},
            content_type='application/json',
        )

    def test_public_signup_happy_path_audit_and_shared_login_flow(self):
        res = self._signup({
            'username': '  citizen_demo1  ',
            'password': self.valid_password,
            'passwordConfirm': self.valid_password,
            'city': '  New Delhi  ',
        })
        self.assertEqual(res.status_code, 201)
        self.assertEqual(
            res.json(),
            {
                'username': 'citizen_demo1',
                'role': 'PUBLIC_USER',
                'hospitalCode': None,
                'savedCity': 'New Delhi',
            },
        )

        user = get_user_model().objects.get(username='citizen_demo1')
        self.assertFalse(user.is_staff)
        self.assertFalse(user.is_superuser)
        self.assertTrue(user.check_password(self.valid_password))
        self.assertNotEqual(user.password, self.valid_password)
        self.assertEqual(user.public_profile.saved_city, 'New Delhi')
        self.assertFalse(StaffProfile.objects.filter(user=user).exists())

        audit = AuditEvent.objects.filter(
            action=AuditEvent.Action.USER_SIGNED_UP,
            target_type='USER',
            target_id=str(user.id),
        ).first()
        self.assertIsNotNone(audit)
        self.assertEqual(audit.outcome, AuditEvent.Outcome.SUCCESS)
        self.assertEqual(audit.actor_role, 'PUBLIC_USER')
        self.assertEqual(audit.metadata.get('savedCity'), 'New Delhi')
        self.assertNotIn(self.valid_password, str(audit.metadata))
        self.assertNotIn('password', str(audit.metadata).lower())

        # Shared login + /auth/me + refresh work cleanly for PUBLIC_USER.
        login_res = self._login('citizen_demo1', self.valid_password)
        self.assertEqual(login_res.status_code, 200)
        tokens = login_res.json()
        decoded = AccessToken(tokens['access'])
        self.assertEqual(decoded['role'], 'PUBLIC_USER')
        self.assertIsNone(decoded['hospital_code'])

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
                'username': 'citizen_demo1',
                'role': 'PUBLIC_USER',
                'hospitalCode': None,
                'savedCity': 'New Delhi',
            },
        )

    def test_signup_rejects_unauthorized_or_privileged_fields(self):
        forbidden_fields = {
            'role': 'HOSPITAL_ADMIN',
            'hospitalCode': 'hosp-001',
            'hospitalId': str(self.hosp1.id),
            'hospital': str(self.hosp1.id),
            'is_staff': True,
            'is_superuser': True,
            'is_active': True,
            'groups': [],
            'user_permissions': [],
        }
        for key, value in forbidden_fields.items():
            payload = {
                'username': f'bad_user_{key}',
                'password': self.valid_password,
                'passwordConfirm': self.valid_password,
                'city': 'New Delhi',
                key: value,
            }
            res = self._signup(payload)
            self.assertEqual(res.status_code, 400, f'Expected 400 for field {key}')
            self.assertFalse(
                get_user_model().objects.filter(username=f'bad_user_{key}').exists()
            )

    def test_signup_validation_and_rate_limiting(self):
        # Password mismatch
        res_mismatch = self._signup({
            'username': 'mismatch_user',
            'password': self.valid_password,
            'passwordConfirm': 'DifferentPassword!999',
            'city': 'Pune',
        })
        self.assertEqual(res_mismatch.status_code, 400)

        # Weak password (rejected by Django password validators)
        res_weak = self._signup({
            'username': 'weak_user',
            'password': 'password',
            'passwordConfirm': 'password',
            'city': 'Pune',
        })
        self.assertEqual(res_weak.status_code, 400)

        # Blank city
        res_city = self._signup({
            'username': 'blank_city_user',
            'password': self.valid_password,
            'passwordConfirm': self.valid_password,
            'city': '   ',
        })
        self.assertEqual(res_city.status_code, 400)

        # Duplicate username (case-insensitive)
        ok_res = self._signup({
            'username': 'dup_user',
            'password': self.valid_password,
            'passwordConfirm': self.valid_password,
            'city': 'Jaipur',
        })
        self.assertEqual(ok_res.status_code, 201)
        dup_res = self._signup({
            'username': 'DUP_USER',
            'password': self.valid_password,
            'passwordConfirm': self.valid_password,
            'city': 'Jaipur',
        })
        self.assertEqual(dup_res.status_code, 409)

        # Rate limiting (isolated throttle override)
        cache.clear()
        with patch.dict(SignupRateThrottle.THROTTLE_RATES, {'public_signup': '2/min'}):
            for idx in range(2):
                r = self._signup({
                    'username': f'rate_user_{idx}',
                    'password': self.valid_password,
                    'passwordConfirm': self.valid_password,
                    'city': 'Jaipur',
                })
                self.assertEqual(r.status_code, 201)
            blocked = self._signup({
                'username': 'rate_user_blocked',
                'password': self.valid_password,
                'passwordConfirm': self.valid_password,
                'city': 'Jaipur',
            })
            self.assertEqual(blocked.status_code, 429)

    def test_public_user_blocked_from_all_private_staff_and_admin_apis(self):
        self._signup({
            'username': 'public_probe',
            'password': self.valid_password,
            'passwordConfirm': self.valid_password,
            'city': 'New Delhi',
        })
        access = self._login('public_probe', self.valid_password).json()['access']
        headers = {'HTTP_AUTHORIZATION': f'Bearer {access}'}

        self.assertEqual(
            self.client.get(reverse('hospital-beds', args=['hosp-001']), **headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                reverse('create-admission'),
                {'bedId': str(self.bed1.id), 'patientReference': 'PAT-NO'},
                content_type='application/json',
                HTTP_IDEMPOTENCY_KEY='pub-denied-key',
                **headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(reverse('hospital-opd-queues', args=['hosp-001']), **headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(reverse('hospital-audit-events', args=['hosp-001']), **headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                reverse('hospital-public-visibility', args=['hosp-001']),
                {'paused': True},
                content_type='application/json',
                **headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(reverse('bed-hold', args=[self.bed1.id]), **headers).status_code,
            403,
        )

    def test_fail_closed_resolution_for_missing_conflicting_and_disabled_accounts(self):
        user_model = get_user_model()
        beds_url = reverse('hospital-beds', args=['hosp-001'])

        # 1. Missing profile
        missing_user = user_model.objects.create_user(
            username='missing_prof', password=self.valid_password
        )
        missing_refresh = RefreshToken.for_user(missing_user)
        missing_hdr = {'HTTP_AUTHORIZATION': f'Bearer {missing_refresh.access_token}'}
        self.assertEqual(self._login('missing_prof', self.valid_password).status_code, 403)
        self.assertEqual(
            self.client.post(
                self.refresh_url,
                {'refresh': str(missing_refresh)},
                content_type='application/json',
            ).status_code,
            403,
        )
        self.assertEqual(self.client.get(self.me_url, **missing_hdr).status_code, 403)
        self.assertEqual(self.client.get(beds_url, **missing_hdr).status_code, 403)

        # 2. Conflicting dual profiles (BOTH StaffProfile and PublicUserProfile)
        dual_user = user_model.objects.create_user(
            username='dual_prof', password=self.valid_password
        )
        StaffProfile.objects.create(
            user=dual_user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hosp1,
        )
        PublicUserProfile.objects.create(user=dual_user, saved_city='New Delhi')
        dual_refresh = RefreshToken.for_user(dual_user)
        dual_hdr = {'HTTP_AUTHORIZATION': f'Bearer {dual_refresh.access_token}'}
        self.assertEqual(self._login('dual_prof', self.valid_password).status_code, 403)
        self.assertEqual(
            self.client.post(
                self.refresh_url,
                {'refresh': str(dual_refresh)},
                content_type='application/json',
            ).status_code,
            403,
        )
        self.assertEqual(self.client.get(self.me_url, **dual_hdr).status_code, 403)
        self.assertEqual(self.client.get(beds_url, **dual_hdr).status_code, 403)

        # 3. Disabled user (login rejected, previously issued refresh & access rejected)
        disabled_user = user_model.objects.create_user(
            username='disabled_staff', password=self.valid_password
        )
        StaffProfile.objects.create(
            user=disabled_user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hosp1,
        )
        tokens = self._login('disabled_staff', self.valid_password).json()
        disabled_user.is_active = False
        disabled_user.save(update_fields=['is_active'])

        self.assertIn(self._login('disabled_staff', self.valid_password).status_code, (401, 403))
        self.assertIn(
            self.client.post(
                self.refresh_url,
                {'refresh': tokens['refresh']},
                content_type='application/json',
            ).status_code,
            (401, 403),
        )
        self.assertIn(
            self.client.get(
                self.me_url,
                HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
            ).status_code,
            (401, 403),
        )
        self.assertIn(
            self.client.get(
                beds_url,
                HTTP_AUTHORIZATION=f"Bearer {tokens['access']}",
            ).status_code,
            (401, 403),
        )

    def test_existing_staff_roles_and_hospital_code_format_preserved(self):
        user_model = get_user_model()
        role_cases = [
            (StaffProfile.Role.TRIAGE_NURSE, self.hosp1, 'hosp-001'),
            (StaffProfile.Role.DOCTOR, self.hosp1, 'hosp-001'),
            (StaffProfile.Role.HOSPITAL_ADMIN, self.hosp1, 'hosp-001'),
            (StaffProfile.Role.PHARMACY_MANAGER, self.hosp1, 'hosp-001'),
            (StaffProfile.Role.CITY_AUTHORITY, None, None),
        ]
        for role, hospital, expected_code in role_cases:
            username = f'role_{role.lower()}'
            u = user_model.objects.create_user(username=username, password=self.valid_password)
            StaffProfile.objects.create(user=u, role=role, hospital=hospital)

            access = self._login(username, self.valid_password).json()['access']
            me_res = self.client.get(
                self.me_url,
                HTTP_AUTHORIZATION=f'Bearer {access}',
            )
            self.assertEqual(me_res.status_code, 200)
            self.assertEqual(
                me_res.json(),
                {
                    'username': username,
                    'role': role,
                    'hospitalCode': expected_code,
                },
            )

    def test_seed_caregrid_refuses_to_promote_existing_public_user(self):
        user_model = get_user_model()
        pub_user = user_model.objects.create_user(
            username='nurse_hosp001',
            password=self.valid_password,
            is_staff=False,
            is_superuser=False,
        )
        PublicUserProfile.objects.create(user=pub_user, saved_city='Mumbai')

        seed_test_data('seed_caregrid')

        pub_user.refresh_from_db()
        self.assertFalse(StaffProfile.objects.filter(user=pub_user).exists())
        self.assertTrue(PublicUserProfile.objects.filter(user=pub_user).exists())
        self.assertTrue(pub_user.check_password(self.valid_password))
        self.assertFalse(pub_user.is_staff)
        self.assertFalse(pub_user.is_superuser)

    def test_refresh_rejects_malformed_and_expired_tokens_with_401(self):
        # Malformed refresh token must return HTTP 401, not 500.
        malformed_res = self.client.post(
            self.refresh_url,
            {'refresh': 'not-a-valid-token'},
            content_type='application/json',
        )
        self.assertEqual(malformed_res.status_code, 401)

        # Expired refresh token must return HTTP 401, not 500.
        user = get_user_model().objects.create_user(
            username='expired_refresh_user',
            password=self.valid_password,
        )
        PublicUserProfile.objects.create(user=user, saved_city='New Delhi')
        expired_refresh = RefreshToken.for_user(user)
        expired_refresh.set_exp(lifetime=timedelta(seconds=-10))

        expired_res = self.client.post(
            self.refresh_url,
            {'refresh': str(expired_refresh)},
            content_type='application/json',
        )
        self.assertEqual(expired_res.status_code, 401)


class PendingCheckAndBulkBedAdditionAPITests(TestCase):
    def setUp(self):
        seed_test_data('seed_caregrid')
        self.password = 'CareGrid-Test-Pass-2026!'
        user_model = get_user_model()

        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.hosp2 = Hospital.objects.get(code='hosp-002')
        self.hosp1_icu = Ward.objects.get(hospital=self.hosp1, ward_type=Ward.WardType.ICU)
        self.hosp1_hdu = Ward.objects.get(hospital=self.hosp1, ward_type=Ward.WardType.HDU)
        self.hosp2_icu = Ward.objects.get(hospital=self.hosp2, ward_type=Ward.WardType.ICU)

        def make_staff(username, role, hospital):
            u = user_model.objects.create_user(username=username, password=self.password)
            StaffProfile.objects.create(user=u, role=role, hospital=hospital)
            return u

        self.admin_hosp1 = make_staff('admin_h1_3a', StaffProfile.Role.HOSPITAL_ADMIN, self.hosp1)
        self.admin_hosp2 = make_staff('admin_h2_3a', StaffProfile.Role.HOSPITAL_ADMIN, self.hosp2)
        self.nurse_hosp1 = make_staff('nurse_h1_3a', StaffProfile.Role.TRIAGE_NURSE, self.hosp1)
        self.doctor_hosp1 = make_staff('doctor_h1_3a', StaffProfile.Role.DOCTOR, self.hosp1)
        self.pharm_hosp1 = make_staff('pharm_h1_3a', StaffProfile.Role.PHARMACY_MANAGER, self.hosp1)
        self.city_auth = make_staff('city_3a', StaffProfile.Role.CITY_AUTHORITY, None)

        self.public_user = user_model.objects.create_user(username='pub_3a', password=self.password)
        PublicUserProfile.objects.create(user=self.public_user, saved_city='New Delhi')

        self.add_url = reverse('ward-add-beds', args=['hosp-001', self.hosp1_icu.id])
        self.hosp1_beds_url = reverse('hospital-beds', args=['hosp-001'])
        self.city_url = reverse('city-availability')

    def _auth(self, user):
        token = str(AccessToken.for_user(user))
        return {'HTTP_AUTHORIZATION': f'Bearer {token}'}

    def _post_add(self, user, body, *, url=None, key=None):
        headers = self._auth(user)
        if key is not None:
            headers['HTTP_IDEMPOTENCY_KEY'] = key
        return self.client.post(
            url or self.add_url,
            body,
            content_type='application/json',
            **headers,
        )

    def test_rbac_strictly_restricts_bulk_bed_addition_to_same_hospital_admin(self):
        forbidden_users = (
            self.admin_hosp2,
            self.nurse_hosp1,
            self.doctor_hosp1,
            self.pharm_hosp1,
            self.city_auth,
            self.public_user,
        )
        for idx, user in enumerate(forbidden_users):
            res = self._post_add(user, {'quantity': 2}, key=f'rbac-deny-{idx}')
            self.assertEqual(res.status_code, 403, f'Expected 403 for {user.username}')

        # Cross-hospital ward UUID under own hospital URL must still return 403.
        cross_ward_url = reverse('ward-add-beds', args=['hosp-001', self.hosp2_icu.id])
        cross_res = self._post_add(
            self.admin_hosp1,
            {'quantity': 2},
            url=cross_ward_url,
            key='rbac-cross-ward',
        )
        self.assertEqual(cross_res.status_code, 403)
        self.assertEqual(BedAdditionBatch.objects.count(), 0)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), 0)

        # Same-hospital HOSPITAL_ADMIN succeeds with 201.
        ok_res = self._post_add(self.admin_hosp1, {'quantity': 2}, key='rbac-ok-1')
        self.assertEqual(ok_res.status_code, 201)
        self.assertEqual(ok_res.json()['status'], Bed.BedStatus.PENDING_CHECK)
        self.assertEqual(ok_res.json()['bedNumbers'], ['ICU-021', 'ICU-022'])

    def test_capacity_math_public_load_exclusion_and_readiness_verification(self):
        # Baseline hosp-001 ICU: 20 physical / 20 operational / 6 available / 0 pending -> NORMAL.
        base_staff = self.client.get(self.hosp1_beds_url, **self._auth(self.admin_hosp1)).json()
        base_icu = next(w for w in base_staff['wards'] if w['id'] == str(self.hosp1_icu.id))
        self.assertEqual(base_icu['physicalCapacity'], 20)
        self.assertEqual(base_icu['operationalCapacity'], 20)
        self.assertEqual(base_icu['availableCount'], 6)
        self.assertEqual(base_icu['pendingCount'], 0)
        self.assertEqual(base_staff['pendingCheckCount'], 0)

        # Pause hosp-002 to verify paused masking stays intact.
        self.hosp2.public_status_paused = True
        self.hosp2.save(update_fields=['public_status_paused'])

        # Add 5 PENDING_CHECK beds to hosp-001 ICU.
        add_res = self._post_add(self.admin_hosp1, {'quantity': 5}, key='cap-math-1')
        self.assertEqual(add_res.status_code, 201)
        add_data = add_res.json()
        self.assertEqual(add_data['physicalCapacity'], 25)
        self.assertEqual(add_data['operationalCapacity'], 20)
        self.assertEqual(add_data['availableCount'], 6)
        self.assertEqual(add_data['pendingCount'], 5)
        self.assertEqual(add_data['bedNumbers'], ['ICU-021', 'ICU-022', 'ICU-023', 'ICU-024', 'ICU-025'])

        # Staff/admin GET /beds exposes separated counts cleanly.
        after_add_staff = self.client.get(self.hosp1_beds_url, **self._auth(self.admin_hosp1)).json()
        after_add_icu = next(w for w in after_add_staff['wards'] if w['id'] == str(self.hosp1_icu.id))
        self.assertEqual(after_add_staff['pendingCheckCount'], 5)
        self.assertEqual(after_add_icu['physicalCapacity'], 25)
        self.assertEqual(after_add_icu['operationalCapacity'], 20)
        self.assertEqual(after_add_icu['availableCount'], 6)
        self.assertEqual(after_add_icu['pendingCount'], 5)

        # Public city-availability (still 1 SQL query) excludes PENDING_CHECK from totals & load.
        with self.assertNumQueries(1):
            pub_res = self.client.get(self.city_url)
        self.assertEqual(pub_res.status_code, 200)
        by_code = {h['id']: h for h in pub_res.json()['hospitals']}
        self.assertEqual(by_code['hosp-001']['beds']['icu'], {'available': 6, 'total': 20})
        self.assertEqual(by_code['hosp-001']['status'], 'NORMAL')
        self.assertEqual(by_code['hosp-002']['status'], 'PAUSED')
        self.assertIsNone(by_code['hosp-002']['beds']['icu']['available'])
        self.assertIsNone(by_code['hosp-002']['beds']['icu']['total'])

        # Filtered ?city= query also stays 1 SQL query.
        with self.assertNumQueries(1):
            filtered_pub = self.client.get(f'{self.city_url}?city=New%20Delhi')
        self.assertEqual(filtered_pub.status_code, 200)
        filtered_h1 = next(h for h in filtered_pub.json()['hospitals'] if h['id'] == 'hosp-001')
        self.assertEqual(filtered_h1['beds']['icu'], {'available': 6, 'total': 20})

        # Confirm 2 PENDING_CHECK beds via mark-ready (requires both attestations).
        created_beds = add_data['beds']
        for pending_bed in created_beds[:2]:
            ready_url = reverse('bed-mark-ready', args=[pending_bed['id']])
            # Missing confirmation -> 400
            bad = self.client.post(
                ready_url,
                {'cleaningConfirmed': True, 'staffAndEquipmentReady': False},
                content_type='application/json',
                **self._auth(self.admin_hosp1),
            )
            self.assertEqual(bad.status_code, 400)

            ok = self.client.post(
                ready_url,
                {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
                content_type='application/json',
                **self._auth(self.admin_hosp1),
            )
            self.assertEqual(ok.status_code, 200)
            self.assertEqual(ok.json()['status'], Bed.BedStatus.AVAILABLE)

        # Now: 25 physical / 22 operational / 8 available / 3 pending.
        after_ready_staff = self.client.get(self.hosp1_beds_url, **self._auth(self.admin_hosp1)).json()
        after_ready_icu = next(w for w in after_ready_staff['wards'] if w['id'] == str(self.hosp1_icu.id))
        self.assertEqual(after_ready_staff['pendingCheckCount'], 3)
        self.assertEqual(after_ready_icu['physicalCapacity'], 25)
        self.assertEqual(after_ready_icu['operationalCapacity'], 22)
        self.assertEqual(after_ready_icu['availableCount'], 8)
        self.assertEqual(after_ready_icu['pendingCount'], 3)

        pub_after = self.client.get(self.city_url).json()
        pub_h1_after = next(h for h in pub_after['hospitals'] if h['id'] == 'hosp-001')
        self.assertEqual(pub_h1_after['beds']['icu'], {'available': 8, 'total': 22})

    def test_pending_beds_never_lower_public_hospital_load_band(self):
        # hosp-003 ICU has 0 available / 18 total -> DIVERSION.
        # Adding 10 PENDING_CHECK beds must NOT change operational total (18) or status (DIVERSION).
        h3 = Hospital.objects.get(code='hosp-003')
        h3_icu = Ward.objects.get(hospital=h3, ward_type=Ward.WardType.ICU)
        admin_h3 = get_user_model().objects.create_user(username='admin_h3_3a', password=self.password)
        StaffProfile.objects.create(user=admin_h3, role=StaffProfile.Role.HOSPITAL_ADMIN, hospital=h3)

        url = reverse('ward-add-beds', args=['hosp-003', h3_icu.id])
        res = self._post_add(admin_h3, {'quantity': 10}, url=url, key='h3-load-check')
        self.assertEqual(res.status_code, 201)

        pub = self.client.get(self.city_url).json()
        pub_h3 = next(h for h in pub['hospitals'] if h['id'] == 'hosp-003')
        self.assertEqual(pub_h3['beds']['icu'], {'available': 0, 'total': 18})
        self.assertEqual(pub_h3['status'], 'DIVERSION')

        # A hospital with ONLY PENDING_CHECK beds reports 0/0 operational and DIVERSION.
        only_pending = Hospital.objects.create(
            code='hosp-pend-only',
            name='Pending Only Clinic',
            area='Test Area',
            city='Pune',
            distance_km=Decimal('9.00'),
            emergency_phone='+91-20-2300-0001',
            avg_opd_wait_mins=0,
        )
        po_ward = Ward.objects.create(
            hospital=only_pending,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        Bed.objects.create(ward=po_ward, bed_number='ICU-001', status=Bed.BedStatus.PENDING_CHECK)
        pub_pune = self.client.get(f'{self.city_url}?city=Pune').json()['hospitals']
        self.assertEqual(pub_pune[0]['beds']['icu'], {'available': 0, 'total': 0})
        self.assertEqual(pub_pune[0]['status'], 'DIVERSION')

    def test_pending_check_beds_cannot_be_held_or_admitted(self):
        add_res = self._post_add(self.admin_hosp1, {'quantity': 1}, key='guard-pending-1')
        self.assertEqual(add_res.status_code, 201)
        pending_bed_id = add_res.json()['beds'][0]['id']

        hold_res = self.client.post(
            reverse('bed-hold', args=[pending_bed_id]),
            content_type='application/json',
            **self._auth(self.nurse_hosp1),
        )
        self.assertEqual(hold_res.status_code, 409)
        self.assertIn('PENDING_CHECK', hold_res.json()['detail'])

        admit_res = self.client.post(
            reverse('create-admission'),
            {'bedId': pending_bed_id, 'patientReference': 'PAT-3A-BLOCK'},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='admit-pending-block',
            **self._auth(self.nurse_hosp1),
        )
        self.assertEqual(admit_res.status_code, 409)
        self.assertIn('PENDING_CHECK', admit_res.json()['detail'])

    def test_validation_and_dry_run_preview(self):
        for bad_qty in (0, -5, 1000, 2.5, True, '5', 'abc', None):
            body = {} if bad_qty is None else {'quantity': bad_qty}
            res = self._post_add(self.admin_hosp1, body, key='bad-qty-key')
            self.assertEqual(res.status_code, 400, f'Expected 400 for quantity={bad_qty!r}')

        # Missing / blank Idempotency-Key when dryRun is false -> 400.
        self.assertEqual(self._post_add(self.admin_hosp1, {'quantity': 2}).status_code, 400)
        self.assertEqual(self._post_add(self.admin_hosp1, {'quantity': 2}, key='   ').status_code, 400)

        # dryRun: true requires no Idempotency-Key and writes zero rows or audit events.
        before_beds = Bed.objects.filter(ward=self.hosp1_icu).count()
        before_audits = AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count()
        dry_res = self._post_add(self.admin_hosp1, {'quantity': 3, 'dryRun': True})
        self.assertEqual(dry_res.status_code, 200)
        dry_data = dry_res.json()
        self.assertIs(dry_data['dryRun'], True)
        self.assertEqual(dry_data['proposedBedNumbers'], ['ICU-021', 'ICU-022', 'ICU-023'])
        self.assertEqual(dry_data['projectedCounts']['physicalCapacity'], 23)
        self.assertEqual(dry_data['projectedCounts']['operationalCapacity'], 20)
        self.assertEqual(dry_data['projectedCounts']['availableCount'], 6)
        self.assertEqual(dry_data['projectedCounts']['pendingCount'], 3)
        self.assertEqual(Bed.objects.filter(ward=self.hosp1_icu).count(), before_beds)
        self.assertEqual(BedAdditionBatch.objects.count(), 0)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), before_audits)

    def test_idempotency_replay_and_mismatch_conflict(self):
        first = self._post_add(self.admin_hosp1, {'quantity': 3}, key='idem-batch-1')
        self.assertEqual(first.status_code, 201)
        self.assertIs(first.json()['replayed'], False)
        self.assertEqual(Bed.objects.filter(ward=self.hosp1_icu).count(), 23)

        # Identical key + ward + quantity -> 200 replay, zero extra beds or audit rows.
        replay = self._post_add(self.admin_hosp1, {'quantity': 3}, key='idem-batch-1')
        self.assertEqual(replay.status_code, 200)
        self.assertIs(replay.json()['replayed'], True)
        self.assertEqual(replay.json()['batchId'], first.json()['batchId'])
        self.assertEqual(replay.json()['bedNumbers'], first.json()['bedNumbers'])
        self.assertEqual(Bed.objects.filter(ward=self.hosp1_icu).count(), 23)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), 1)

        # Same key + changed quantity -> 409 Conflict.
        diff_qty = self._post_add(self.admin_hosp1, {'quantity': 4}, key='idem-batch-1')
        self.assertEqual(diff_qty.status_code, 409)
        self.assertEqual(Bed.objects.filter(ward=self.hosp1_icu).count(), 23)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), 1)

        # Same key + different ward in same hospital -> 409 Conflict.
        hdu_url = reverse('ward-add-beds', args=['hosp-001', self.hosp1_hdu.id])
        diff_ward = self._post_add(self.admin_hosp1, {'quantity': 3}, url=hdu_url, key='idem-batch-1')
        self.assertEqual(diff_ward.status_code, 409)
        self.assertEqual(Bed.objects.filter(ward=self.hosp1_hdu).count(), 15)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), 1)

    def test_audit_event_recorded_and_fails_closed_on_db_error(self):
        ok_res = self._post_add(self.admin_hosp1, {'quantity': 2}, key='audit-ok-1')
        self.assertEqual(ok_res.status_code, 201)

        event = AuditEvent.objects.get(action=AuditEvent.Action.BEDS_ADDED)
        self.assertEqual(event.outcome, AuditEvent.Outcome.SUCCESS)
        self.assertEqual(event.actor_id, self.admin_hosp1.id)
        self.assertEqual(event.actor_role, StaffProfile.Role.HOSPITAL_ADMIN)
        self.assertEqual(event.hospital_id, self.hosp1.id)
        self.assertEqual(event.target_type, 'WARD')
        self.assertEqual(event.target_id, str(self.hosp1_icu.id))
        self.assertEqual(event.metadata['wardId'], str(self.hosp1_icu.id))
        self.assertEqual(event.metadata['quantity'], 2)
        self.assertEqual(event.metadata['bedNumbers'], ['ICU-021', 'ICU-022'])
        self.assertEqual(event.metadata['bedStatus'], Bed.BedStatus.PENDING_CHECK)
        self.assertEqual(event.metadata['bedAdditionBatchId'], ok_res.json()['batchId'])

        # Force DB failure during audit write -> entire transaction rolls back.
        before_beds = Bed.objects.filter(ward=self.hosp1_icu).count()
        before_batches = BedAdditionBatch.objects.count()
        with patch('core.models.AuditEvent.objects.create', side_effect=DatabaseError('audit disk full')):
            with self.assertRaises(DatabaseError):
                add_beds_to_ward(
                    'hosp-001',
                    self.hosp1_icu.id,
                    raw_quantity=3,
                    idempotency_key='audit-fail-closed-1',
                    user=self.admin_hosp1,
                    profile=self.admin_hosp1.staff_profile,
                )

        self.assertEqual(Bed.objects.filter(ward=self.hosp1_icu).count(), before_beds)
        self.assertEqual(BedAdditionBatch.objects.count(), before_batches)


class BulkBedAdditionConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.password = 'CareGrid-Test-Pass-2026!'
        self.hospital = Hospital.objects.create(
            code='conc-3a',
            name='Concurrency Test Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-3333',
            avg_opd_wait_mins=10,
        )
        self.icu_ward = Ward.objects.create(
            hospital=self.hospital,
            name='ICU Ward',
            ward_type=Ward.WardType.ICU,
        )
        self.hdu_ward = Ward.objects.create(
            hospital=self.hospital,
            name='HDU Ward',
            ward_type=Ward.WardType.HDU,
        )
        Bed.objects.create(ward=self.icu_ward, bed_number='ICU-001', status=Bed.BedStatus.AVAILABLE)

        user_model = get_user_model()
        self.admin_user = user_model.objects.create_user(
            username='conc_admin_3a',
            password=self.password,
        )
        self.admin_profile = StaffProfile.objects.create(
            user=self.admin_user,
            role=StaffProfile.Role.HOSPITAL_ADMIN,
            hospital=self.hospital,
        )

    def test_concurrent_additions_to_same_ward_produce_unique_bed_numbers(self):
        barrier = threading.Barrier(2)
        results = []
        errors = []
        lock = threading.Lock()

        def worker(key, qty):
            try:
                barrier.wait(timeout=5)
                payload, created = add_beds_to_ward(
                    self.hospital.code,
                    self.icu_ward.id,
                    raw_quantity=qty,
                    idempotency_key=key,
                    user=self.admin_user,
                    profile=self.admin_profile,
                )
                with lock:
                    results.append((created, payload['bedNumbers']))
            except Exception as exc:
                with lock:
                    errors.append(exc)
            finally:
                connections.close_all()

        t1 = threading.Thread(target=worker, args=('conc-key-1', 3))
        t2 = threading.Thread(target=worker, args=('conc-key-2', 3))
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 2)
        self.assertTrue(all(created for created, _ in results))
        all_new = results[0][1] + results[1][1]
        self.assertEqual(len(all_new), 6)
        self.assertEqual(len(set(all_new)), 6)
        self.assertEqual(
            Bed.objects.filter(ward=self.icu_ward).count(),
            7,
        )
        self.assertEqual(
            Bed.objects.filter(ward=self.icu_ward, status=Bed.BedStatus.PENDING_CHECK).count(),
            6,
        )

    def test_concurrent_same_key_different_wards_rejects_mismatch_with_conflict(self):
        barrier = threading.Barrier(2)
        outcomes = []
        lock = threading.Lock()

        def worker(ward_id):
            try:
                barrier.wait(timeout=5)
                payload, created = add_beds_to_ward(
                    self.hospital.code,
                    ward_id,
                    raw_quantity=2,
                    idempotency_key='shared-cross-ward-key',
                    user=self.admin_user,
                    profile=self.admin_profile,
                )
                with lock:
                    outcomes.append(('CREATED' if created else 'REPLAY', payload['wardId']))
            except BedConflictError:
                with lock:
                    outcomes.append(('CONFLICT', str(ward_id)))
            finally:
                connections.close_all()

        t1 = threading.Thread(target=worker, args=(self.icu_ward.id,))
        t2 = threading.Thread(target=worker, args=(self.hdu_ward.id,))
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)

        statuses = sorted(kind for kind, _ in outcomes)
        self.assertEqual(statuses, ['CONFLICT', 'CREATED'])
        self.assertEqual(BedAdditionBatch.objects.count(), 1)
        self.assertEqual(AuditEvent.objects.filter(action=AuditEvent.Action.BEDS_ADDED).count(), 1)
        self.assertEqual(Bed.objects.filter(status=Bed.BedStatus.PENDING_CHECK).count(), 2)


class HospitalProfileAndDepartmentManagementTests(TestCase):
    def setUp(self):
        seed_test_data('seed_caregrid')
        self.password = 'CareGrid-Test-Pass-2026!'
        user_model = get_user_model()

        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.hosp2 = Hospital.objects.get(code='hosp-002')
        self.gen_queue = OpdQueue.objects.get(hospital=self.hosp1, code='GEN-OPD')
        self.card_queue = OpdQueue.objects.get(hospital=self.hosp1, code='CARD-OPD')
        self.hosp2_queue = OpdQueue.objects.get(hospital=self.hosp2, code='GEN-OPD')

        def make_staff(username, role, hospital):
            u = user_model.objects.create_user(username=username, password=self.password)
            StaffProfile.objects.create(user=u, role=role, hospital=hospital)
            return u

        self.admin_hosp1 = make_staff('admin_h1_3c', StaffProfile.Role.HOSPITAL_ADMIN, self.hosp1)
        self.admin_hosp2 = make_staff('admin_h2_3c', StaffProfile.Role.HOSPITAL_ADMIN, self.hosp2)
        self.nurse_hosp1 = make_staff('nurse_h1_3c', StaffProfile.Role.TRIAGE_NURSE, self.hosp1)
        self.doctor_hosp1 = make_staff('doctor_h1_3c', StaffProfile.Role.DOCTOR, self.hosp1)
        self.pharm_hosp1 = make_staff('pharm_h1_3c', StaffProfile.Role.PHARMACY_MANAGER, self.hosp1)
        self.city_auth = make_staff('city_3c', StaffProfile.Role.CITY_AUTHORITY, None)
        self.public_user = user_model.objects.create_user(username='pub_3c', password=self.password)
        PublicUserProfile.objects.create(user=self.public_user, saved_city='New Delhi')

        self.profile_url = reverse('hospital-profile', args=['hosp-001'])
        self.gen_queue_url = reverse('hospital-opd-queue-update', args=['hosp-001', self.gen_queue.id])
        self.card_queue_url = reverse('hospital-opd-queue-update', args=['hosp-001', self.card_queue.id])

    def _auth(self, user):
        token = str(AccessToken.for_user(user))
        return {'HTTP_AUTHORIZATION': f'Bearer {token}'}

    def test_rbac_restricts_profile_and_queue_updates_to_same_hospital_admin(self):
        forbidden = (
            self.admin_hosp2,
            self.nurse_hosp1,
            self.doctor_hosp1,
            self.pharm_hosp1,
            self.city_auth,
            self.public_user,
        )
        for user in forbidden:
            self.assertEqual(
                self.client.get(self.profile_url, **self._auth(user)).status_code,
                403,
                f'Expected GET profile 403 for {user.username}',
            )
            self.assertEqual(
                self.client.patch(
                    self.profile_url,
                    {'name': 'Unauthorized Name'},
                    content_type='application/json',
                    **self._auth(user),
                ).status_code,
                403,
                f'Expected PATCH profile 403 for {user.username}',
            )
            self.assertEqual(
                self.client.patch(
                    self.gen_queue_url,
                    {'name': 'Unauthorized Dept'},
                    content_type='application/json',
                    **self._auth(user),
                ).status_code,
                403,
                f'Expected PATCH queue 403 for {user.username}',
            )

        # Cross-hospital queue_id under own hospital URL -> 403 + ACCESS_DENIED audit.
        cross_url = reverse('hospital-opd-queue-update', args=['hosp-001', self.hosp2_queue.id])
        before_denied = AuditEvent.objects.filter(
            action=AuditEvent.Action.ACCESS_DENIED,
            reason_code='HOSPITAL_SCOPE_DENIED',
        ).count()
        cross_res = self.client.patch(
            cross_url,
            {'name': 'Tampered Queue'},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(cross_res.status_code, 403)
        self.assertEqual(
            AuditEvent.objects.filter(
                action=AuditEvent.Action.ACCESS_DENIED,
                reason_code='HOSPITAL_SCOPE_DENIED',
            ).count(),
            before_denied + 1,
        )

    def test_hospital_profile_update_propagates_to_public_city_endpoints_and_audits(self):
        get_res = self.client.get(self.profile_url, **self._auth(self.admin_hosp1))
        self.assertEqual(get_res.status_code, 200)
        self.assertEqual(get_res.json()['code'], 'hosp-001')

        # Reject protected/unexpected fields with 400.
        for bad_payload in (
            {'code': 'hosp-hacked'},
            {'emergencyPhone': 'disabled'},
            {'isActive': False},
            {'is_active': False},
            {'publicStatusPaused': True},
            {'public_status_paused': True},
            {'id': '00000000-0000-0000-0000-000000000000'},
            {'city': '   '},
            {'avgOpdWaitMins': True},
            {},
        ):
            res = self.client.patch(
                self.profile_url,
                bad_payload,
                content_type='application/json',
                **self._auth(self.admin_hosp1),
            )
            self.assertEqual(res.status_code, 400, f'Expected 400 for {bad_payload!r}')

        patch_res = self.client.patch(
            self.profile_url,
            {
                'name': '  City General Central  ',
                'area': '  Midtown District  ',
                'city': '  Navi   Mumbai  ',
                'avgOpdWaitMins': 25,
            },
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(patch_res.status_code, 200)
        data = patch_res.json()
        self.assertEqual(data['name'], 'City General Central')
        self.assertEqual(data['area'], 'Midtown District')
        self.assertEqual(data['city'], 'Navi Mumbai')
        self.assertEqual(data['emergencyPhone'], 'Contact unavailable')
        self.assertEqual(data['avgOpdWaitMins'], 25)

        # Public cities & city-availability (still 1 query!) reflect the update.
        cities_res = self.client.get(reverse('public-cities'))
        self.assertEqual(cities_res.status_code, 200)
        self.assertIn('Navi Mumbai', cities_res.json()['cities'])

        with self.assertNumQueries(1):
            avail_res = self.client.get(f"{reverse('city-availability')}?city=Navi%20Mumbai")
        self.assertEqual(avail_res.status_code, 200)
        hospitals = avail_res.json()['hospitals']
        self.assertEqual(len(hospitals), 1)
        self.assertEqual(hospitals[0]['id'], 'hosp-001')
        self.assertEqual(hospitals[0]['name'], 'City General Central')
        self.assertEqual(hospitals[0]['area'], 'Midtown District')

        # Audit event stores field names only (zero raw values).
        # Because city & area changed without fresh coordinates, stale coords were cleared too.
        event = AuditEvent.objects.get(action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED)
        self.assertEqual(event.actor_id, self.admin_hosp1.id)
        self.assertEqual(event.hospital_id, self.hosp1.id)
        self.assertEqual(
            event.metadata,
            {
                'changedFields': [
                    'area',
                    'avgOpdWaitMins',
                    'city',
                    'latitude',
                    'longitude',
                    'name',
                ]
            },
        )
        self.assertIsNone(data['latitude'])
        self.assertIsNone(data['longitude'])
        self.assertIsNone(hospitals[0]['latitude'])
        self.assertIsNone(hospitals[0]['longitude'])

        # No-op patch writes zero extra audit rows.
        noop_res = self.client.patch(
            self.profile_url,
            {'city': 'Navi Mumbai'},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(noop_res.status_code, 200)
        self.assertEqual(
            AuditEvent.objects.filter(action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED).count(),
            1,
        )

    def test_department_rename_deactivation_guards_and_reactivation(self):
        # Reject protected/unexpected fields on queue PATCH.
        for bad_payload in (
            {'code': 'NEW-OPD'},
            {'hospital': str(self.hosp2.id)},
            {'last_token_seq': 99},
            {'isActive': 'false'},
            {'name': '   '},
            {'name': 'Cardio A', 'department': 'Cardio B'},
            {},
        ):
            res = self.client.patch(
                self.gen_queue_url,
                bad_payload,
                content_type='application/json',
                **self._auth(self.admin_hosp1),
            )
            self.assertEqual(res.status_code, 400, f'Expected 400 for {bad_payload!r}')

        # Renaming GEN-OPD preserves existing tokens.
        before_token_count = OpdToken.objects.filter(queue=self.gen_queue).count()
        rename_res = self.client.patch(
            self.gen_queue_url,
            {'department': 'Internal Medicine OPD'},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(rename_res.status_code, 200)
        self.assertEqual(rename_res.json()['name'], 'Internal Medicine OPD')
        self.assertEqual(OpdToken.objects.filter(queue=self.gen_queue).count(), before_token_count)

        # GEN-OPD has unresolved tokens for today (UTC) -> deactivation blocked (409).
        block_res = self.client.patch(
            self.gen_queue_url,
            {'isActive': False},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(block_res.status_code, 409)
        self.assertIn('unresolved token', block_res.json()['detail'].lower())
        self.gen_queue.refresh_from_db()
        self.assertTrue(self.gen_queue.is_active)

        # Create a clean queue with ONLY a prior-day unresolved token + today COMPLETED token.
        test_queue = OpdQueue.objects.create(
            hospital=self.hosp1,
            code='DERM-OPD',
            name='Dermatology OPD',
            is_active=True,
        )
        yesterday = timezone.now().date() - timedelta(days=1)
        today = timezone.now().date()
        OpdToken.objects.create(
            queue=test_queue,
            service_date=yesterday,
            sequence_number=1,
            display_number='DERM-001',
            patient_reference='PAT-YEST-3C',
            status=OpdToken.Status.WAITING,
        )
        OpdToken.objects.create(
            queue=test_queue,
            service_date=today,
            sequence_number=1,
            display_number='DERM-001',
            patient_reference='PAT-DONE-3C',
            status=OpdToken.Status.COMPLETED,
        )
        derm_url = reverse('hospital-opd-queue-update', args=['hosp-001', test_queue.id])

        deactivate_res = self.client.patch(
            derm_url,
            {'isActive': False},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(deactivate_res.status_code, 200)
        self.assertIs(deactivate_res.json()['isActive'], False)
        # Historical tokens preserved untouched.
        self.assertEqual(OpdToken.objects.filter(queue=test_queue).count(), 2)

        # Reactivating succeeds and preserves historical tokens.
        reactivate_res = self.client.patch(
            derm_url,
            {'isActive': True},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(reactivate_res.status_code, 200)
        self.assertIs(reactivate_res.json()['isActive'], True)
        self.assertEqual(OpdToken.objects.filter(queue=test_queue).count(), 2)
        self.assertEqual(
            AuditEvent.objects.filter(action=AuditEvent.Action.OPD_QUEUE_UPDATED).count(),
            3,
        )

    def test_profile_and_queue_updates_fail_closed_when_audit_fails(self):
        original_name = self.hosp1.name
        with patch('core.models.AuditEvent.objects.create', side_effect=DatabaseError('audit fail')):
            with self.assertRaises(DatabaseError):
                update_hospital_profile(
                    'hosp-001',
                    payload={'name': 'Should Rollback'},
                    user=self.admin_hosp1,
                    profile=self.admin_hosp1.staff_profile,
                )
        self.hosp1.refresh_from_db()
        self.assertEqual(self.hosp1.name, original_name)

        original_queue_name = self.card_queue.name
        with patch('core.models.AuditEvent.objects.create', side_effect=DatabaseError('audit fail')):
            with self.assertRaises(DatabaseError):
                update_opd_queue(
                    'hosp-001',
                    self.card_queue.id,
                    payload={'name': 'Should Rollback Dept'},
                    user=self.admin_hosp1,
                    profile=self.admin_hosp1.staff_profile,
                )
        self.card_queue.refresh_from_db()
        self.assertEqual(self.card_queue.name, original_queue_name)

    def test_public_city_availability_coordinate_validation_and_half_pair_masking(self):
        # Set one hospital to a half-pair and one to None/None.
        h2 = Hospital.objects.get(code='hosp-002')
        h2.latitude = Decimal('28.700000')
        h2.longitude = None
        h2.save(update_fields=['latitude', 'longitude'])

        h3 = Hospital.objects.get(code='hosp-003')
        h3.latitude = None
        h3.longitude = None
        h3.save(update_fields=['latitude', 'longitude'])

        with self.assertNumQueries(1):
            res = self.client.get(reverse('city-availability'))
        self.assertEqual(res.status_code, 200)
        by_code = {h['id']: h for h in res.json()['hospitals']}
        self.assertAlmostEqual(by_code['hosp-001']['latitude'], 28.613939, places=6)
        self.assertAlmostEqual(by_code['hosp-001']['longitude'], 77.209021, places=6)
        self.assertIsNone(by_code['hosp-002']['latitude'])
        self.assertIsNone(by_code['hosp-002']['longitude'])
        self.assertIsNone(by_code['hosp-003']['latitude'])
        self.assertIsNone(by_code['hosp-003']['longitude'])

        with self.assertNumQueries(1):
            filtered = self.client.get(f"{reverse('city-availability')}?city=New%20Delhi")
        self.assertEqual(filtered.status_code, 200)
        self.assertIsNotNone(filtered.json()['hospitals'][0]['latitude'])

    def test_profile_coordinate_validation_and_stale_coordinate_invalidation(self):
        # Reject half-pair, out-of-range, bool, string, and mixed-null inputs.
        for bad_payload in (
            {'latitude': 18.5204},
            {'longitude': 73.8567},
            {'latitude': 18.5204, 'longitude': None},
            {'latitude': None, 'longitude': 73.8567},
            {'latitude': 95.0, 'longitude': 73.8567},
            {'latitude': 18.5204, 'longitude': -181.0},
            {'latitude': True, 'longitude': 73.8567},
            {'latitude': '28.6', 'longitude': 77.2},
        ):
            res = self.client.patch(
                self.profile_url,
                bad_payload,
                content_type='application/json',
                **self._auth(self.admin_hosp1),
            )
            self.assertEqual(res.status_code, 400, f'Expected 400 for {bad_payload!r}')

        # Valid pair update persists and appears in both profile and public feed.
        ok_res = self.client.patch(
            self.profile_url,
            {'latitude': 18.5204, 'longitude': 73.8567},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(ok_res.status_code, 200)
        self.assertAlmostEqual(ok_res.json()['latitude'], 18.5204, places=6)
        self.assertAlmostEqual(ok_res.json()['longitude'], 73.8567, places=6)

        # Updating non-location field (name / avgOpdWaitMins) preserves valid coordinates.
        name_res = self.client.patch(
            self.profile_url,
            {'name': 'City General Renamed', 'avgOpdWaitMins': 19},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(name_res.status_code, 200)
        self.assertAlmostEqual(name_res.json()['latitude'], 18.5204, places=6)
        self.assertAlmostEqual(name_res.json()['longitude'], 73.8567, places=6)

        # Updating area WITHOUT fresh coordinates auto-clears stale coordinates.
        area_res = self.client.patch(
            self.profile_url,
            {'area': 'New Midtown'},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(area_res.status_code, 200)
        self.assertIsNone(area_res.json()['latitude'])
        self.assertIsNone(area_res.json()['longitude'])
        pub_after_clear = next(
            h for h in self.client.get(reverse('city-availability')).json()['hospitals']
            if h['id'] == 'hosp-001'
        )
        self.assertIsNone(pub_after_clear['latitude'])
        self.assertIsNone(pub_after_clear['longitude'])
        latest_audit = AuditEvent.objects.filter(
            action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED
        ).order_by('-created_at', '-id').first()
        self.assertEqual(latest_audit.metadata['changedFields'], ['area', 'latitude', 'longitude'])

        # Updating city WITH fresh coordinates saves both cleanly.
        city_with_coords = self.client.patch(
            self.profile_url,
            {'city': 'Pune', 'latitude': 18.5314, 'longitude': 73.8446},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(city_with_coords.status_code, 200)
        self.assertEqual(city_with_coords.json()['city'], 'Pune')
        self.assertAlmostEqual(city_with_coords.json()['latitude'], 18.5314, places=6)
        self.assertAlmostEqual(city_with_coords.json()['longitude'], 73.8446, places=6)

        # Explicit clear (both null) succeeds.
        clear_res = self.client.patch(
            self.profile_url,
            {'latitude': None, 'longitude': None},
            content_type='application/json',
            **self._auth(self.admin_hosp1),
        )
        self.assertEqual(clear_res.status_code, 200)
        self.assertIsNone(clear_res.json()['latitude'])
        self.assertIsNone(clear_res.json()['longitude'])


class HostedReadinessHardeningTests(TestCase):
    def setUp(self):
        cache.clear()
        self.password = 'CareGrid-Test-Pass-2026!'
        self.hospital = Hospital.objects.create(
            code='sec-hosp',
            name='Security Test Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('2.00'),
            emergency_phone='+91-11-2300-4444',
            avg_opd_wait_mins=10,
        )
        self.user = get_user_model().objects.create_user(
            username='throttle_user_5a2',
            password=self.password,
        )
        StaffProfile.objects.create(
            user=self.user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=self.hospital,
        )

    def tearDown(self):
        cache.clear()

    def test_database_url_parsing_with_verified_tls_and_local_fallback(self):
        # DATABASE_URL without explicit sslmode defaults to verify-full + percent-decoding.
        neon_cfg = build_database_config({
            'DATABASE_URL': 'postgresql://app%5Fuser:p%40ss%21word@db.example.neon.tech:5432/caregrid_db?channel_binding=require',
        })
        self.assertEqual(neon_cfg['HOST'], 'db.example.neon.tech')
        self.assertEqual(neon_cfg['PORT'], '5432')
        self.assertEqual(neon_cfg['NAME'], 'caregrid_db')
        self.assertEqual(neon_cfg['USER'], 'app_user')
        self.assertEqual(neon_cfg['PASSWORD'], 'p@ss!word')
        self.assertEqual(neon_cfg['CONN_MAX_AGE'], 0)
        self.assertEqual(neon_cfg['OPTIONS']['sslmode'], 'verify-full')
        self.assertEqual(neon_cfg['OPTIONS']['channel_binding'], 'require')

        # Explicit sslmode in DATABASE_URL is honored.
        explicit_cfg = build_database_config({
            'DATABASE_URL': 'postgres://u:p@db.example.neon.tech/mydb?sslmode=require',
            'POSTGRES_CONN_MAX_AGE': '60',
        })
        self.assertEqual(explicit_cfg['OPTIONS']['sslmode'], 'require')
        self.assertEqual(explicit_cfg['CONN_MAX_AGE'], 60)

        # Invalid scheme fails closed.
        with self.assertRaises(ImproperlyConfigured):
            build_database_config({'DATABASE_URL': 'mysql://u:p@localhost/mydb'})

        # Fallback to individual POSTGRES_* vars leaves sslmode unset for local Docker.
        local_cfg = build_database_config({
            'POSTGRES_DB': 'local_db',
            'POSTGRES_USER': 'local_user',
            'POSTGRES_PASSWORD': 'local_password',
            'POSTGRES_HOST': 'db',
            'POSTGRES_PORT': '5432',
        })
        self.assertEqual(local_cfg['NAME'], 'local_db')
        self.assertEqual(local_cfg['USER'], 'local_user')
        self.assertEqual(local_cfg['HOST'], 'db')
        self.assertNotIn('sslmode', local_cfg['OPTIONS'])
        self.assertEqual(local_cfg['CONN_MAX_AGE'], 0)

    def test_admin_disabled_returns_404_while_api_remains_live(self):
        urlconf_name = '_caregrid_test_admin_disabled_urls'
        mod = types.ModuleType(urlconf_name)
        mod.urlpatterns = build_urlpatterns(False)
        sys.modules[urlconf_name] = mod
        try:
            with override_settings(ROOT_URLCONF=urlconf_name):
                clear_url_caches()
                self.assertEqual(self.client.get('/admin/').status_code, 404)
                self.assertEqual(self.client.get('/admin/login/').status_code, 404)
                self.assertEqual(self.client.get('/api/core/healthz').status_code, 200)
                self.assertEqual(self.client.get('/api/core/public/cities').status_code, 200)
        finally:
            sys.modules.pop(urlconf_name, None)
            clear_url_caches()

    @override_settings(CAREGRID_ENABLE_STAFF_INVITATIONS=False)
    def test_invite_endpoints_closed_before_validation_or_email(self):
        for route in ('auth-invite-verify-email', 'auth-invite-redeem'):
            response = self.client.post(reverse(route), {}, content_type='application/json')
            self.assertIn(response.status_code, (401, 403))

    def test_database_url_preserves_ca_and_channel_binding(self):
        config = build_database_config({
            'DATABASE_URL': 'postgresql://localhost/db?sslrootcert=system&channel_binding=require',
        })
        self.assertEqual(config['OPTIONS']['sslmode'], 'verify-full')
        self.assertEqual(config['OPTIONS']['sslrootcert'], 'system')
        self.assertEqual(config['OPTIONS']['channel_binding'], 'require')

    def test_hosted_security_settings_when_debug_is_false(self):
        hosted = build_security_settings(False, {})
        self.assertEqual(hosted['SECURE_PROXY_SSL_HEADER'], ('HTTP_X_FORWARDED_PROTO', 'https'))
        self.assertIs(hosted['SECURE_SSL_REDIRECT'], True)
        self.assertIs(hosted['SESSION_COOKIE_SECURE'], True)
        self.assertIs(hosted['CSRF_COOKIE_SECURE'], True)
        self.assertIs(hosted['SECURE_CONTENT_TYPE_NOSNIFF'], True)
        self.assertEqual(hosted['SECURE_HSTS_SECONDS'], 3600)
        self.assertIs(hosted['SECURE_HSTS_INCLUDE_SUBDOMAINS'], False)
        self.assertIs(hosted['SECURE_HSTS_PRELOAD'], False)

        override_redirect = build_security_settings(False, {'DJANGO_SECURE_SSL_REDIRECT': 'False'})
        self.assertIs(override_redirect['SECURE_SSL_REDIRECT'], False)

        dev = build_security_settings(True, {})
        self.assertIsNone(dev['SECURE_PROXY_SSL_HEADER'])
        self.assertIs(dev['SECURE_SSL_REDIRECT'], False)
        self.assertIs(dev['SESSION_COOKIE_SECURE'], False)
        self.assertIs(dev['CSRF_COOKIE_SECURE'], False)
        self.assertEqual(dev['SECURE_HSTS_SECONDS'], 0)

    def test_login_and_refresh_throttles_return_429_when_exceeded(self):
        login_url = reverse('auth-login')
        refresh_url = reverse('auth-refresh')
        refresh_token = str(RefreshToken.for_user(self.user))

        with patch.object(AuthLoginRateThrottle, 'get_rate', return_value='2/min'):
            r1 = self.client.post(
                login_url,
                {'username': self.user.username, 'password': 'wrong-password'},
                content_type='application/json',
            )
            r2 = self.client.post(
                login_url,
                {'username': self.user.username, 'password': 'wrong-password'},
                content_type='application/json',
            )
            r3 = self.client.post(
                login_url,
                {'username': self.user.username, 'password': 'wrong-password'},
                content_type='application/json',
            )
            self.assertEqual(r1.status_code, 401)
            self.assertEqual(r2.status_code, 401)
            self.assertEqual(r3.status_code, 429)

        cache.clear()
        with patch.object(AuthRefreshRateThrottle, 'get_rate', return_value='2/min'):
            f1 = self.client.post(
                refresh_url,
                {'refresh': refresh_token},
                content_type='application/json',
            )
            f2 = self.client.post(
                refresh_url,
                {'refresh': refresh_token},
                content_type='application/json',
            )
            f3 = self.client.post(
                refresh_url,
                {'refresh': refresh_token},
                content_type='application/json',
            )
            self.assertEqual(f1.status_code, 200)
            self.assertEqual(f2.status_code, 200)
            self.assertEqual(f3.status_code, 429)


@override_settings(CAREGRID_ENABLE_STAFF_INVITATIONS=True)
class StaffInvitationAPITests(TestCase):
    """Verify hospital-scoped invitation creation, masking, revocation, CLI, and audit privacy."""

    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid', stdout=StringIO())
        user_model = get_user_model()
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.hosp2 = Hospital.objects.get(code='hosp-002')

        self.admin_h1 = user_model.objects.get(username='admin_hosp001')
        self.nurse_h1 = user_model.objects.get(username='nurse_hosp001')
        self.city_admin = user_model.objects.get(username='city_admin')

        self.doctor_h1 = user_model.objects.create_user(
            username='doctor_inv_h1',
            password='Doc-Invite-Test-Password-1!',
        )
        StaffProfile.objects.create(
            user=self.doctor_h1,
            role=StaffProfile.Role.DOCTOR,
            hospital=self.hosp1,
        )

        self.public_user = user_model.objects.create_user(
            username='public_inv_user',
            password='Pub-Invite-Test-Password-1!',
        )
        PublicUserProfile.objects.create(
            user=self.public_user,
            saved_city='New Delhi',
        )

        self.admin_h1_headers = self._auth_headers(self.admin_h1)
        self.nurse_h1_headers = self._auth_headers(self.nurse_h1)
        self.doctor_h1_headers = self._auth_headers(self.doctor_h1)
        self.city_headers = self._auth_headers(self.city_admin)
        self.public_headers = self._auth_headers(self.public_user)

    @staticmethod
    def _auth_headers(user):
        token = str(RefreshToken.for_user(user).access_token)
        return {'HTTP_AUTHORIZATION': f'Bearer {token}'}

    def test_hospital_admin_creates_nurse_and_doctor_invitations_with_digest_only(self):
        from .models import StaffInvitation
        from .services import hash_invitation_code

        url = reverse('hospital-invitations', kwargs={'hospital_code': 'hosp-001'})
        for role, email, expected_mask in [
            ('TRIAGE_NURSE', '  Nurse.One@CareGrid.DEMO ', 'n***@caregrid.demo'),
            ('DOCTOR', 'doc.alpha@caregrid.demo', 'd***@caregrid.demo'),
        ]:
            resp = self.client.post(
                url,
                data=json.dumps({
                    'role': role,
                    'intendedEmail': email,
                    'expiresHours': 24,
                }),
                content_type='application/json',
                **self.admin_h1_headers,
            )
            self.assertEqual(resp.status_code, 201, resp.content)
            body = resp.json()
            raw_code = body['invitationCode']
            self.assertTrue(len(raw_code) >= 32)
            self.assertEqual(body['role'], role)
            self.assertEqual(body['maskedRecipient'], expected_mask)
            self.assertEqual(body['status'], 'ACTIVE')
            self.assertEqual(body['codePrefix'], raw_code[:8])
            self.assertNotIn('codeDigest', body)
            self.assertNotIn('intendedEmail', body)

            inv = StaffInvitation.objects.get(id=body['id'])
            self.assertEqual(inv.intended_email, email.strip().lower())
            self.assertEqual(inv.code_digest, hash_invitation_code(raw_code))
            self.assertNotEqual(inv.code_digest, raw_code)
            self.assertEqual(inv.code_prefix, raw_code[:8])

            audit = AuditEvent.objects.filter(
                action=AuditEvent.Action.STAFF_INVITATION_CREATED,
                target_id=str(inv.id),
            ).first()
            self.assertIsNotNone(audit)
            serialized_metadata = json.dumps(audit.metadata)
            self.assertNotIn(raw_code, serialized_metadata)
            self.assertNotIn(inv.code_digest, serialized_metadata)
            self.assertNotIn(inv.intended_email, serialized_metadata)
            self.assertEqual(audit.metadata.get('codePrefix'), inv.code_prefix)
            self.assertEqual(audit.metadata.get('role'), role)
            self.assertEqual(audit.metadata.get('hospitalCode'), 'hosp-001')

        # List endpoint returns safe masked metadata and never plaintext/digest
        list_resp = self.client.get(url, **self.admin_h1_headers)
        self.assertEqual(list_resp.status_code, 200)
        list_body = list_resp.json()
        self.assertEqual(list_body['hospitalCode'], 'hosp-001')
        self.assertEqual(len(list_body['invitations']), 2)
        for item in list_body['invitations']:
            self.assertNotIn('invitationCode', item)
            self.assertNotIn('codeDigest', item)
            self.assertNotIn('code_digest', item)
            self.assertNotIn('intendedEmail', item)
            self.assertIn('***@caregrid.demo', item['maskedRecipient'])

    def test_hospital_api_blocks_privileged_roles_and_unknown_fields(self):
        url = reverse('hospital-invitations', kwargs={'hospital_code': 'hosp-001'})

        for forbidden_role in ('HOSPITAL_ADMIN', 'CITY_AUTHORITY'):
            resp = self.client.post(
                url,
                data=json.dumps({
                    'role': forbidden_role,
                    'intendedEmail': 'blocked@caregrid.demo',
                }),
                content_type='application/json',
                **self.admin_h1_headers,
            )
            self.assertEqual(resp.status_code, 403)

        bad_role = self.client.post(
            url,
            data=json.dumps({
                'role': 'PUBLIC_USER',
                'intendedEmail': 'invalid@caregrid.demo',
            }),
            content_type='application/json',
            **self.admin_h1_headers,
        )
        self.assertEqual(bad_role.status_code, 400)

        extra_field = self.client.post(
            url,
            data=json.dumps({
                'role': 'DOCTOR',
                'intendedEmail': 'doc@caregrid.demo',
                'hospitalCode': 'hosp-002',
            }),
            content_type='application/json',
            **self.admin_h1_headers,
        )
        self.assertEqual(extra_field.status_code, 400)

        for bad_hours in (0, 169, True, '24'):
            bad_expiry = self.client.post(
                url,
                data=json.dumps({
                    'role': 'DOCTOR',
                    'intendedEmail': 'doc@caregrid.demo',
                    'expiresHours': bad_hours,
                }),
                content_type='application/json',
                **self.admin_h1_headers,
            )
            self.assertEqual(bad_expiry.status_code, 400)

    def test_cross_hospital_and_role_isolation_on_invitations(self):
        from .services import create_staff_invitation

        inv_h2, _ = create_staff_invitation(
            hospital=self.hosp2,
            role='TRIAGE_NURSE',
            intended_email='h2.nurse@caregrid.demo',
            expires_hours=48,
            actor=None,
            allow_hospital_admin=True,
        )
        url_h1 = reverse('hospital-invitations', kwargs={'hospital_code': 'hosp-001'})
        url_h2 = reverse('hospital-invitations', kwargs={'hospital_code': 'hosp-002'})
        revoke_h2 = reverse(
            'hospital-invitation-revoke',
            kwargs={'hospital_code': 'hosp-002', 'invitation_id': inv_h2.id},
        )

        # hosp-001 admin cannot list, create, or revoke hosp-002 invitations
        self.assertEqual(self.client.get(url_h2, **self.admin_h1_headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                url_h2,
                data=json.dumps({'role': 'DOCTOR', 'intendedEmail': 'x@caregrid.demo'}),
                content_type='application/json',
                **self.admin_h1_headers,
            ).status_code,
            403,
        )
        self.assertEqual(self.client.post(revoke_h2, **self.admin_h1_headers).status_code, 403)

        # CITY_AUTHORITY (read-only), TRIAGE_NURSE, DOCTOR, and PUBLIC_USER all get 403
        for headers in (
            self.city_headers,
            self.nurse_h1_headers,
            self.doctor_h1_headers,
            self.public_headers,
        ):
            self.assertEqual(self.client.get(url_h1, **headers).status_code, 403)
            self.assertEqual(
                self.client.post(
                    url_h1,
                    data=json.dumps({'role': 'DOCTOR', 'intendedEmail': 'y@caregrid.demo'}),
                    content_type='application/json',
                    **headers,
                ).status_code,
                403,
            )
            self.assertEqual(self.client.post(revoke_h2, **headers).status_code, 403)

    def test_revocation_lifecycle_and_conflict_guards(self):
        from .models import StaffInvitation
        from .services import create_staff_invitation

        inv, _ = create_staff_invitation(
            hospital=self.hosp1,
            role='TRIAGE_NURSE',
            intended_email='revoke.me@caregrid.demo',
            expires_hours=48,
            actor=self.admin_h1,
            allow_hospital_admin=False,
        )
        revoke_url = reverse(
            'hospital-invitation-revoke',
            kwargs={'hospital_code': 'hosp-001', 'invitation_id': inv.id},
        )

        # First revocation succeeds
        r1 = self.client.post(revoke_url, **self.admin_h1_headers)
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()['status'], 'REVOKED')
        inv.refresh_from_db()
        self.assertIsNotNone(inv.revoked_at)
        self.assertEqual(inv.revoked_by, self.admin_h1)

        audit = AuditEvent.objects.filter(
            action=AuditEvent.Action.STAFF_INVITATION_REVOKED,
            target_id=str(inv.id),
        ).first()
        self.assertIsNotNone(audit)
        self.assertNotIn('revoke.me@caregrid.demo', json.dumps(audit.metadata))

        # Re-revoking returns 409
        r2 = self.client.post(revoke_url, **self.admin_h1_headers)
        self.assertEqual(r2.status_code, 409)

        # Revoking an already-used invitation returns 409
        used_inv, _ = create_staff_invitation(
            hospital=self.hosp1,
            role='DOCTOR',
            intended_email='used.doc@caregrid.demo',
            expires_hours=48,
            actor=self.admin_h1,
            allow_hospital_admin=False,
        )
        StaffInvitation.objects.filter(id=used_inv.id).update(used_at=timezone.now())
        used_revoke_url = reverse(
            'hospital-invitation-revoke',
            kwargs={'hospital_code': 'hosp-001', 'invitation_id': used_inv.id},
        )
        self.assertEqual(
            self.client.post(used_revoke_url, **self.admin_h1_headers).status_code,
            409,
        )

        # Wrong hospital returns 404
        inv_h2, _ = create_staff_invitation(
            hospital=self.hosp2,
            role='DOCTOR',
            intended_email='other.doc@caregrid.demo',
            expires_hours=48,
            actor=None,
            allow_hospital_admin=True,
        )
        wrong_hosp_url = reverse(
            'hospital-invitation-revoke',
            kwargs={'hospital_code': 'hosp-001', 'invitation_id': inv_h2.id},
        )
        self.assertEqual(
            self.client.post(wrong_hosp_url, **self.admin_h1_headers).status_code,
            404,
        )

    def test_create_hospital_admin_invite_cli_command(self):
        from .models import StaffInvitation
        from .services import hash_invitation_code

        out = StringIO()
        call_command(
            'create_hospital_admin_invite',
            '--hospital',
            'hosp-001',
            '--email',
            'new.admin@caregrid.demo',
            '--expires-hours',
            '72',
            stdout=out,
        )
        output = out.getvalue()
        self.assertIn('Invitation Code (ONE-TIME):', output)
        raw_code = output.split('Invitation Code (ONE-TIME):')[1].splitlines()[0].strip()
        self.assertTrue(len(raw_code) >= 32)

        inv = StaffInvitation.objects.get(code_digest=hash_invitation_code(raw_code))
        self.assertEqual(inv.role, StaffInvitation.Role.HOSPITAL_ADMIN)
        self.assertEqual(inv.hospital, self.hosp1)
        self.assertEqual(inv.intended_email, 'new.admin@caregrid.demo')
        self.assertEqual(inv.code_prefix, raw_code[:8])

        audit = AuditEvent.objects.filter(
            action=AuditEvent.Action.STAFF_INVITATION_CREATED,
            target_id=str(inv.id),
        ).first()
        self.assertIsNotNone(audit)
        serialized_metadata = json.dumps(audit.metadata)
        self.assertNotIn(raw_code, serialized_metadata)
        self.assertNotIn(inv.code_digest, serialized_metadata)
        self.assertNotIn('new.admin@caregrid.demo', serialized_metadata)

        # Inactive hospital and invalid expiry fail closed
        self.hosp2.is_active = False
        self.hosp2.save(update_fields=['is_active'])
        with self.assertRaises(CommandError):
            call_command(
                'create_hospital_admin_invite',
                '--hospital',
                'hosp-002',
                '--email',
                'inactive@caregrid.demo',
                stdout=StringIO(),
            )
        with self.assertRaises(CommandError):
            call_command(
                'create_hospital_admin_invite',
                '--hospital',
                'hosp-001',
                '--email',
                'badexpiry@caregrid.demo',
                '--expires-hours',
                '200',
                stdout=StringIO(),
            )


@override_settings(CAREGRID_ENABLE_STAFF_INVITATIONS=True)
class StaffInvitationRedemptionTests(TestCase):
    """Verify 2-step email ownership verification, redemption, collisions, and throttles."""

    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid', stdout=StringIO())
        user_model = get_user_model()
        self.hosp1 = Hospital.objects.get(code='hosp-001')
        self.admin_h1 = user_model.objects.get(username='admin_hosp001')
        self.admin_h1_headers = {
            'HTTP_AUTHORIZATION': f'Bearer {RefreshToken.for_user(self.admin_h1).access_token}'
        }
        self.verify_url = reverse('auth-invite-verify-email')
        self.redeem_url = reverse('auth-invite-redeem')

    @staticmethod
    def _extract_verification_code(email_body):
        match = re.search(r'\b(\d{6})\b', email_body)
        if not match:
            raise AssertionError(f'6-digit verification code not found in email body: {email_body}')
        return match.group(1)

    def _create_invite_via_api(self, role='TRIAGE_NURSE', email='invitee.nurse@caregrid.demo'):
        url = reverse('hospital-invitations', kwargs={'hospital_code': 'hosp-001'})
        resp = self.client.post(
            url,
            data=json.dumps({'role': role, 'intendedEmail': email, 'expiresHours': 24}),
            content_type='application/json',
            **self.admin_h1_headers,
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp.json()

    def test_happy_path_nurse_api_and_hospital_admin_cli_redemption_and_login(self):
        from django.core import mail

        from .models import StaffInvitation
        from .services import hash_invitation_code

        # 1) TRIAGE_NURSE created via Hospital Admin API
        nurse_invite = self._create_invite_via_api(
            role='TRIAGE_NURSE',
            email='verified.nurse@caregrid.demo',
        )
        nurse_code = nurse_invite['invitationCode']

        mail.outbox.clear()
        verify_resp = self.client.post(
            self.verify_url,
            data=json.dumps({
                'invitationCode': nurse_code,
                'email': '  Verified.Nurse@CareGrid.DEMO ',
            }),
            content_type='application/json',
        )
        self.assertEqual(verify_resp.status_code, 200, verify_resp.content)
        verify_body = verify_resp.json()
        self.assertEqual(verify_body['expiresInMinutes'], 10)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ['verified.nurse@caregrid.demo'])
        vcode = self._extract_verification_code(mail.outbox[0].body)
        # Never leak the verification code in the API response
        self.assertNotIn(vcode, json.dumps(verify_body))

        inv_row = StaffInvitation.objects.get(id=nurse_invite['id'])
        self.assertTrue(inv_row.email_verification_digest)
        self.assertNotIn(vcode, inv_row.email_verification_digest)

        redeem_resp = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': nurse_code,
                'email': 'verified.nurse@caregrid.demo',
                'verificationCode': vcode,
                'username': 'new_verified_nurse',
                'password': 'Strong-Nurse-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(redeem_resp.status_code, 201, redeem_resp.content)
        self.assertEqual(redeem_resp.json(), {
            'username': 'new_verified_nurse',
            'role': 'TRIAGE_NURSE',
            'hospitalCode': 'hosp-001',
            'hospitalName': self.hosp1.name,
        })

        user_model = get_user_model()
        created_nurse = user_model.objects.get(username='new_verified_nurse')
        self.assertFalse(created_nurse.is_staff)
        self.assertFalse(created_nurse.is_superuser)
        self.assertEqual(created_nurse.email, 'verified.nurse@caregrid.demo')
        self.assertEqual(created_nurse.staff_profile.role, StaffProfile.Role.TRIAGE_NURSE)
        self.assertEqual(created_nurse.staff_profile.hospital, self.hosp1)

        inv_row.refresh_from_db()
        self.assertIsNotNone(inv_row.used_at)
        self.assertEqual(inv_row.used_by, created_nurse)
        self.assertEqual(inv_row.email_verification_digest, '')
        self.assertIsNone(inv_row.email_verification_expires_at)

        audit = AuditEvent.objects.filter(
            action=AuditEvent.Action.STAFF_INVITATION_REDEEMED,
            target_id=str(inv_row.id),
        ).first()
        self.assertIsNotNone(audit)
        meta_json = json.dumps(audit.metadata)
        self.assertNotIn(nurse_code, meta_json)
        self.assertNotIn(vcode, meta_json)
        self.assertNotIn(inv_row.code_digest, meta_json)
        self.assertNotIn('verified.nurse@caregrid.demo', meta_json)

        # Immediately able to log in via /api/core/auth/login
        login_resp = self.client.post(
            reverse('auth-login'),
            data=json.dumps({
                'username': 'new_verified_nurse',
                'password': 'Strong-Nurse-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(login_resp.status_code, 200, login_resp.content)

        # 2) HOSPITAL_ADMIN created via restricted CLI command
        out = StringIO()
        call_command(
            'create_hospital_admin_invite',
            '--hospital',
            'hosp-001',
            '--email',
            'verified.admin@caregrid.demo',
            stdout=out,
        )
        admin_code = out.getvalue().split('Invitation Code (ONE-TIME):')[1].splitlines()[0].strip()

        mail.outbox.clear()
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({
                    'invitationCode': admin_code,
                    'email': 'verified.admin@caregrid.demo',
                }),
                content_type='application/json',
            ).status_code,
            200,
        )
        admin_vcode = self._extract_verification_code(mail.outbox[0].body)
        admin_redeem = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': admin_code,
                'email': 'verified.admin@caregrid.demo',
                'verificationCode': admin_vcode,
                'username': 'new_verified_admin',
                'password': 'Strong-Admin-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(admin_redeem.status_code, 201, admin_redeem.content)
        created_admin = user_model.objects.get(username='new_verified_admin')
        self.assertFalse(created_admin.is_staff)
        self.assertFalse(created_admin.is_superuser)
        self.assertEqual(created_admin.staff_profile.role, StaffProfile.Role.HOSPITAL_ADMIN)
        self.assertEqual(created_admin.staff_profile.hospital, self.hosp1)
        self.assertIsNotNone(
            StaffInvitation.objects.get(code_digest=hash_invitation_code(admin_code)).used_at
        )

    def test_email_verification_required_lockout_and_expiry_enforced(self):
        from django.core import mail

        from .models import StaffInvitation

        invite = self._create_invite_via_api(email='lockout.nurse@caregrid.demo')
        code = invite['invitationCode']
        user_model = get_user_model()

        # Redeeming before requesting email verification fails closed
        no_verify = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': code,
                'email': 'lockout.nurse@caregrid.demo',
                'verificationCode': '123456',
                'username': 'should_not_exist_1',
                'password': 'Strong-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(no_verify.status_code, 400)
        self.assertFalse(user_model.objects.filter(username='should_not_exist_1').exists())

        # Request verification code
        mail.outbox.clear()
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({'invitationCode': code, 'email': 'lockout.nurse@caregrid.demo'}),
                content_type='application/json',
            ).status_code,
            200,
        )
        real_vcode = self._extract_verification_code(mail.outbox[0].body)
        wrong_vcode = '000000' if real_vcode != '000000' else '999999'

        # 5 wrong attempts commit counter & lock out even if real code is sent on 6th try
        for attempt in range(1, 6):
            bad_resp = self.client.post(
                self.redeem_url,
                data=json.dumps({
                    'invitationCode': code,
                    'email': 'lockout.nurse@caregrid.demo',
                    'verificationCode': wrong_vcode,
                    'username': f'should_not_exist_{attempt}',
                    'password': 'Strong-Password-9!',
                }),
                content_type='application/json',
            )
            self.assertEqual(bad_resp.status_code, 400)
            inv_row = StaffInvitation.objects.get(id=invite['id'])
            self.assertEqual(inv_row.email_verification_attempts, attempt)

        locked_resp = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': code,
                'email': 'lockout.nurse@caregrid.demo',
                'verificationCode': real_vcode,
                'username': 'should_not_exist_locked',
                'password': 'Strong-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(locked_resp.status_code, 400)
        self.assertFalse(user_model.objects.filter(username='should_not_exist_locked').exists())

        # Expired verification code fails closed
        invite2 = self._create_invite_via_api(email='expired.vcode@caregrid.demo')
        code2 = invite2['invitationCode']
        mail.outbox.clear()
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({'invitationCode': code2, 'email': 'expired.vcode@caregrid.demo'}),
                content_type='application/json',
            ).status_code,
            200,
        )
        vcode2 = self._extract_verification_code(mail.outbox[0].body)
        StaffInvitation.objects.filter(id=invite2['id']).update(
            email_verification_expires_at=timezone.now() - timedelta(minutes=1)
        )
        expired_resp = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': code2,
                'email': 'expired.vcode@caregrid.demo',
                'verificationCode': vcode2,
                'username': 'should_not_exist_exp',
                'password': 'Strong-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(expired_resp.status_code, 400)
        self.assertFalse(user_model.objects.filter(username='should_not_exist_exp').exists())

    def test_invalid_expired_revoked_wrong_email_and_extra_fields_fail_closed(self):
        from .models import StaffInvitation

        user_model = get_user_model()
        invite = self._create_invite_via_api(email='strict.nurse@caregrid.demo')
        code = invite['invitationCode']

        # Wrong email / unknown code on verify-email return identical generic 400
        wrong_email = self.client.post(
            self.verify_url,
            data=json.dumps({'invitationCode': code, 'email': 'attacker@caregrid.demo'}),
            content_type='application/json',
        )
        unknown_code = self.client.post(
            self.verify_url,
            data=json.dumps({'invitationCode': 'not-a-real-code', 'email': 'strict.nurse@caregrid.demo'}),
            content_type='application/json',
        )
        self.assertEqual(wrong_email.status_code, 400)
        self.assertEqual(unknown_code.status_code, 400)
        self.assertEqual(wrong_email.json()['detail'], unknown_code.json()['detail'])

        # Extra role / hospitalCode fields strictly rejected with 400
        for extra_payload in (
            {
                'invitationCode': code,
                'email': 'strict.nurse@caregrid.demo',
                'verificationCode': '123456',
                'username': 'extra_role_user',
                'password': 'Strong-Password-9!',
                'role': 'HOSPITAL_ADMIN',
            },
            {
                'invitationCode': code,
                'email': 'strict.nurse@caregrid.demo',
                'verificationCode': '123456',
                'username': 'extra_hosp_user',
                'password': 'Strong-Password-9!',
                'hospitalCode': 'hosp-002',
            },
        ):
            self.assertEqual(
                self.client.post(
                    self.redeem_url,
                    data=json.dumps(extra_payload),
                    content_type='application/json',
                ).status_code,
                400,
            )

        # Revoked and expired invitations fail closed
        revoke_url = reverse(
            'hospital-invitation-revoke',
            kwargs={'hospital_code': 'hosp-001', 'invitation_id': invite['id']},
        )
        self.assertEqual(self.client.post(revoke_url, **self.admin_h1_headers).status_code, 200)
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({'invitationCode': code, 'email': 'strict.nurse@caregrid.demo'}),
                content_type='application/json',
            ).status_code,
            400,
        )

        expired_invite = self._create_invite_via_api(email='expired.inv@caregrid.demo')
        StaffInvitation.objects.filter(id=expired_invite['id']).update(
            expires_at=timezone.now() - timedelta(minutes=5)
        )
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({
                    'invitationCode': expired_invite['invitationCode'],
                    'email': 'expired.inv@caregrid.demo',
                }),
                content_type='application/json',
            ).status_code,
            400,
        )
        self.assertFalse(user_model.objects.filter(email='expired.inv@caregrid.demo').exists())

    def test_existing_public_user_username_or_email_collision_blocked_with_409(self):
        from django.core import mail

        user_model = get_user_model()
        existing_public = user_model.objects.create_user(
            username='existing_public_member',
            email='taken.public@caregrid.demo',
            password='Public-Password-9!',
        )
        PublicUserProfile.objects.create(user=existing_public, saved_city='New Delhi')

        # 1) Email collision
        inv_email = self._create_invite_via_api(email='taken.public@caregrid.demo')
        mail.outbox.clear()
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({
                    'invitationCode': inv_email['invitationCode'],
                    'email': 'taken.public@caregrid.demo',
                }),
                content_type='application/json',
            ).status_code,
            200,
        )
        vcode_email = self._extract_verification_code(mail.outbox[0].body)
        resp_email = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': inv_email['invitationCode'],
                'email': 'taken.public@caregrid.demo',
                'verificationCode': vcode_email,
                'username': 'brand_new_staff_name',
                'password': 'Strong-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(resp_email.status_code, 409)
        self.assertFalse(StaffProfile.objects.filter(user=existing_public).exists())
        self.assertTrue(PublicUserProfile.objects.filter(user=existing_public).exists())

        # 2) Username collision (case-insensitive)
        inv_user = self._create_invite_via_api(email='free.email@caregrid.demo')
        mail.outbox.clear()
        self.assertEqual(
            self.client.post(
                self.verify_url,
                data=json.dumps({
                    'invitationCode': inv_user['invitationCode'],
                    'email': 'free.email@caregrid.demo',
                }),
                content_type='application/json',
            ).status_code,
            200,
        )
        vcode_user = self._extract_verification_code(mail.outbox[0].body)
        resp_user = self.client.post(
            self.redeem_url,
            data=json.dumps({
                'invitationCode': inv_user['invitationCode'],
                'email': 'free.email@caregrid.demo',
                'verificationCode': vcode_user,
                'username': 'Existing_Public_Member',
                'password': 'Strong-Password-9!',
            }),
            content_type='application/json',
        )
        self.assertEqual(resp_user.status_code, 409)
        self.assertFalse(StaffProfile.objects.filter(user=existing_public).exists())

    def test_invite_endpoints_enforce_429_rate_throttles(self):
        from core.views import InviteRedeemRateThrottle, InviteVerifyEmailRateThrottle

        cache.clear()
        with patch.object(InviteVerifyEmailRateThrottle, 'get_rate', return_value='2/hour'):
            codes = [
                self.client.post(
                    self.verify_url,
                    data=json.dumps({'invitationCode': 'invalid', 'email': 'a@caregrid.demo'}),
                    content_type='application/json',
                ).status_code
                for _ in range(3)
            ]
            self.assertEqual(codes, [400, 400, 429])

        cache.clear()
        with patch.object(InviteRedeemRateThrottle, 'get_rate', return_value='2/hour'):
            codes = [
                self.client.post(
                    self.redeem_url,
                    data=json.dumps({
                        'invitationCode': 'invalid',
                        'email': 'a@caregrid.demo',
                        'verificationCode': '123456',
                        'username': 'throttle_user',
                        'password': 'Strong-Password-9!',
                    }),
                    content_type='application/json',
                ).status_code
                for _ in range(3)
            ]
            self.assertEqual(codes, [400, 400, 429])


@override_settings(CAREGRID_ENABLE_STAFF_INVITATIONS=True)
class StaffInvitationConcurrencyTests(TransactionTestCase):
    """Verify two concurrent redemptions of one verified invitation create strictly 1 user."""

    def test_two_threads_redeeming_same_invitation_allow_exactly_one_success(self):
        from django.core import mail

        from core.services import (
            InvitationServiceError,
            create_staff_invitation,
            redeem_staff_invitation,
            request_invitation_email_verification,
        )

        hosp = Hospital.objects.create(
            code='hosp-conc-inv',
            name='Concurrency Demo Hospital',
            area='Central',
            city='New Delhi',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-11-2300-9999',
            avg_opd_wait_mins=15,
            is_active=True,
        )
        invitation, raw_code = create_staff_invitation(
            hospital=hosp,
            role='TRIAGE_NURSE',
            intended_email='race.nurse@caregrid.demo',
            expires_hours=24,
            actor=None,
            allow_hospital_admin=True,
        )
        mail.outbox.clear()
        request_invitation_email_verification(raw_code, 'race.nurse@caregrid.demo')
        match = re.search(r'\b(\d{6})\b', mail.outbox[0].body)
        self.assertIsNotNone(match)
        vcode = match.group(1)

        barrier = threading.Barrier(2)
        outcomes = []
        lock = threading.Lock()

        def worker(username):
            try:
                barrier.wait(timeout=5)
                result = redeem_staff_invitation(
                    raw_code,
                    'race.nurse@caregrid.demo',
                    vcode,
                    username,
                    'Strong-Race-Password-9!',
                )
                with lock:
                    outcomes.append(('ok', result['username']))
            except InvitationServiceError as exc:
                with lock:
                    outcomes.append(('error', str(exc)))
            finally:
                connections.close_all()

        t1 = threading.Thread(target=worker, args=('race_user_one',))
        t2 = threading.Thread(target=worker, args=('race_user_two',))
        t1.start()
        t2.start()
        t1.join(timeout=15)
        t2.join(timeout=15)

        successes = [item for item in outcomes if item[0] == 'ok']
        failures = [item for item in outcomes if item[0] == 'error']
        self.assertEqual(len(successes), 1, outcomes)
        self.assertEqual(len(failures), 1, outcomes)

        user_model = get_user_model()
        self.assertEqual(user_model.objects.filter(email='race.nurse@caregrid.demo').count(), 1)
        self.assertEqual(StaffProfile.objects.filter(hospital=hosp).count(), 1)
        invitation.refresh_from_db()
        self.assertIsNotNone(invitation.used_at)


class MultiCityAndMaharashtraSeedTests(TestCase):
    def setUp(self):
        cache.clear()
        seed_test_data('seed_caregrid')
        seed_test_data('seed_maharashtra_demo')
        self.login_url = reverse('auth-login')
        self.cities_url = reverse('public-cities')
        self.availability_url = reverse('city-availability')
        self.signup_url = reverse('auth-signup')
        self.demo_password = TEST_PASSWORD

    def tearDown(self):
        cache.clear()

    def _auth(self, username, password=None):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': password or self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200, res.content)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_chhatrapati_sambhajinagar_aliases_and_city_id_deduplicate_to_one_city(self):
        # All state-qualified MH aliases & cityId resolve identically in 1 SQL query
        queries = [
            {'city': 'Chhatrapati Sambhajinagar'},
            {'city': '  chhatrapati   sambhajinagar , maharashtra '},
            {'city': 'Aurangabad, Maharashtra'},
            {'city': '  AURANGABAD   (MH)  '},
            {'city': 'aurangabad, mh'},
            {'cityId': 'chhatrapati-sambhajinagar-mh'},
        ]
        expected_ids = ['hosp-csn-001', 'hosp-csn-002']
        for params in queries:
            with self.assertNumQueries(1):
                res = self.client.get(self.availability_url, params)
            self.assertEqual(res.status_code, 200, params)
            payload = res.json()
            self.assertEqual([h['id'] for h in payload['hospitals']], expected_ids)

        # Public /cities returns each active city ONCE (deduplicated by city_id)
        with self.assertNumQueries(1):
            cities_res = self.client.get(self.cities_url)
        self.assertEqual(cities_res.status_code, 200)
        body = cities_res.json()
        self.assertEqual(
            body['cities'],
            ['Chhatrapati Sambhajinagar (Aurangabad), Maharashtra', 'New Delhi'],
        )
        self.assertEqual(
            body['cityOptions'],
            [
                {
                    'cityId': 'chhatrapati-sambhajinagar-mh',
                    'name': 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
                    'state': 'Maharashtra',
                },
                {
                    'cityId': 'new-delhi',
                    'name': 'New Delhi',
                    'state': 'Delhi',
                },
            ],
        )

    def test_aurangabad_bihar_is_distinct_and_empty_never_mixes_with_maharashtra(self):
        for params in (
            {'city': 'Aurangabad, Bihar'},
            {'city': '  aurangabad (BR) '},
            {'cityId': 'aurangabad-br'},
        ):
            with self.assertNumQueries(1):
                res = self.client.get(self.availability_url, params)
            self.assertEqual(res.status_code, 200, params)
            payload = res.json()
            self.assertEqual(payload['hospitals'], [])
            self.assertIsNone(payload['updatedAt'])

    def test_unqualified_aurangabad_returns_explicit_ambiguous_400_across_apis(self):
        for raw_query in ('Aurangabad', '  aurangabad  ', 'AURANGABAD'):
            res = self.client.get(self.availability_url, {'city': raw_query})
            self.assertEqual(res.status_code, 400)
            data = res.json()
            self.assertEqual(data['code'], 'CITY_AMBIGUOUS')
            candidate_ids = [c['cityId'] for c in data['candidates']]
            self.assertEqual(
                candidate_ids,
                ['chhatrapati-sambhajinagar-mh', 'aurangabad-br'],
            )
            self.assertIn('Maharashtra', data['detail'])
            self.assertIn('Bihar', data['detail'])

        # Signup rejects unqualified Aurangabad cleanly
        signup_res = self.client.post(
            self.signup_url,
            {
                'username': 'ambig_city_user',
                'password': 'Strong-Password-99!',
                'passwordConfirm': 'Strong-Password-99!',
                'city': 'Aurangabad',
            },
            content_type='application/json',
        )
        self.assertEqual(signup_res.status_code, 400)
        self.assertEqual(signup_res.json()['code'], 'CITY_AMBIGUOUS')

        # Hospital profile PATCH rejects unqualified Aurangabad cleanly
        admin_headers = self._auth('admin_csn001')
        patch_res = self.client.patch(
            reverse('hospital-profile', args=['hosp-csn-001']),
            {'city': '  aurangabad '},
            content_type='application/json',
            **admin_headers,
        )
        self.assertEqual(patch_res.status_code, 400)
        self.assertEqual(patch_res.json()['code'], 'CITY_AMBIGUOUS')

    def test_maharashtra_pending_bed_and_verify_ready_do_not_affect_new_delhi(self):
        nd_before = self.client.get(
            self.availability_url, {'city': 'New Delhi'}
        ).json()
        mh_before = self.client.get(
            self.availability_url, {'cityId': 'chhatrapati-sambhajinagar-mh'}
        ).json()

        csn1_before = next(h for h in mh_before['hospitals'] if h['id'] == 'hosp-csn-001')
        csn2_before = next(h for h in mh_before['hospitals'] if h['id'] == 'hosp-csn-002')
        ward = Ward.objects.get(hospital__code='hosp-csn-001', ward_type=Ward.WardType.ICU)

        # Admin adds 2 PENDING_CHECK beds -> public operational totals stay unchanged!
        admin_headers = self._auth('admin_csn001')
        add_res = self.client.post(
            reverse('ward-add-beds', args=['hosp-csn-001', ward.id]),
            {'quantity': 2, 'dryRun': False},
            content_type='application/json',
            HTTP_IDEMPOTENCY_KEY='mh-add-pending-001',
            **admin_headers,
        )
        self.assertEqual(add_res.status_code, 201)
        new_bed_id = add_res.json()['beds'][0]['id']

        mh_after_add = self.client.get(
            self.availability_url, {'cityId': 'chhatrapati-sambhajinagar-mh'}
        ).json()
        nd_after_add = self.client.get(
            self.availability_url, {'city': 'New Delhi'}
        ).json()
        self.assertEqual(nd_after_add, nd_before)
        csn1_after_add = next(h for h in mh_after_add['hospitals'] if h['id'] == 'hosp-csn-001')
        self.assertEqual(csn1_after_add['beds']['icu'], csn1_before['beds']['icu'])

        # Nurse verifies 1 new bed ready -> ONLY hosp-csn-001 & MH totals rise by +1
        nurse_headers = self._auth('nurse_csn001')
        ready_res = self.client.post(
            reverse('bed-mark-ready', args=[new_bed_id]),
            {'cleaningConfirmed': True, 'staffAndEquipmentReady': True},
            content_type='application/json',
            **nurse_headers,
        )
        self.assertEqual(ready_res.status_code, 200)

        mh_after_ready = self.client.get(
            self.availability_url, {'cityId': 'chhatrapati-sambhajinagar-mh'}
        ).json()
        nd_after_ready = self.client.get(
            self.availability_url, {'city': 'New Delhi'}
        ).json()
        self.assertEqual(nd_after_ready, nd_before)

        csn1_after_ready = next(h for h in mh_after_ready['hospitals'] if h['id'] == 'hosp-csn-001')
        csn2_after_ready = next(h for h in mh_after_ready['hospitals'] if h['id'] == 'hosp-csn-002')
        self.assertEqual(
            csn1_after_ready['beds']['icu']['available'],
            csn1_before['beds']['icu']['available'] + 1,
        )
        self.assertEqual(
            csn1_after_ready['beds']['icu']['total'],
            csn1_before['beds']['icu']['total'] + 1,
        )
        self.assertEqual(csn2_after_ready['beds']['icu'], csn2_before['beds']['icu'])

    def test_single_hospital_paused_city_returns_no_numeric_availability_and_null_updated_at(self):
        solo = Hospital.objects.create(
            code='hosp-solo-br',
            name='CareGrid Demo Solo Bihar Clinic',
            area='Central Demo Area',
            city='Aurangabad, Bihar',
            city_id='aurangabad-br',
            distance_km=Decimal('1.50'),
            emergency_phone='+91-000-000-3001',
            avg_opd_wait_mins=15,
            is_active=True,
            public_status_paused=True,
            public_pause_reason='Demo pause active.',
            public_paused_at=timezone.now(),
        )
        ward = Ward.objects.create(hospital=solo, name='ICU', ward_type=Ward.WardType.ICU)
        Bed.objects.create(ward=ward, bed_number='ICU-001', status=Bed.BedStatus.AVAILABLE)

        with self.assertNumQueries(1):
            res = self.client.get(self.availability_url, {'city': 'Aurangabad, Bihar'})
        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertIsNone(payload['updatedAt'])
        self.assertEqual(len(payload['hospitals']), 1)
        item = payload['hospitals'][0]
        self.assertEqual(item['status'], 'PAUSED')
        self.assertIsNone(item['lastUpdated'])
        self.assertEqual(
            item['beds'],
            {
                'icu': {'available': None, 'total': None},
                'hdu': {'available': None, 'total': None},
                'general': {'available': None, 'total': None},
            },
        )

    def test_cross_city_and_cross_hospital_rbac_boundaries(self):
        nd_bed = Bed.objects.filter(
            ward__hospital__code='hosp-001', status=Bed.BedStatus.AVAILABLE
        ).first()
        csn1_bed = Bed.objects.filter(
            ward__hospital__code='hosp-csn-001', status=Bed.BedStatus.AVAILABLE
        ).first()
        csn2_bed = Bed.objects.filter(
            ward__hospital__code='hosp-csn-002', status=Bed.BedStatus.AVAILABLE
        ).first()
        nd_queue = OpdQueue.objects.get(hospital__code='hosp-001', code='GEN-OPD')
        csn1_queue = OpdQueue.objects.get(hospital__code='hosp-csn-001', code='GEN-OPD')
        csn2_queue = OpdQueue.objects.get(hospital__code='hosp-csn-002', code='GEN-OPD')

        mh_nurse = self._auth('nurse_csn001')
        mh_admin = self._auth('admin_csn001')
        nd_nurse = self._auth('nurse_hosp001')

        # MH staff blocked (403) on New Delhi AND other MH hospital (hosp-csn-002)
        for headers in (mh_nurse, mh_admin):
            for forbidden_hosp, forbidden_bed, forbidden_queue in (
                ('hosp-001', nd_bed, nd_queue),
                ('hosp-csn-002', csn2_bed, csn2_queue),
            ):
                self.assertEqual(
                    self.client.get(reverse('hospital-beds', args=[forbidden_hosp]), **headers).status_code,
                    403,
                )
                self.assertEqual(
                    self.client.post(reverse('bed-hold', args=[forbidden_bed.id]), **headers).status_code,
                    403,
                )
                self.assertEqual(
                    self.client.get(reverse('hospital-opd-queues', args=[forbidden_hosp]), **headers).status_code,
                    403,
                )
                self.assertEqual(
                    self.client.post(
                        reverse('queue-tokens', args=[forbidden_queue.id]),
                        {'patientReference': 'PAT-CROSS-1', 'priority': 'NORMAL'},
                        content_type='application/json',
                        **headers,
                    ).status_code,
                    403,
                )
                self.assertEqual(
                    self.client.post(reverse('queue-call-next', args=[forbidden_queue.id]), **headers).status_code,
                    403,
                )

        # New Delhi staff blocked (403) on Maharashtra hospitals
        self.assertEqual(
            self.client.get(reverse('hospital-beds', args=['hosp-csn-001']), **nd_nurse).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(reverse('bed-hold', args=[csn1_bed.id]), **nd_nurse).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(reverse('hospital-opd-queues', args=['hosp-csn-001']), **nd_nurse).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                reverse('queue-tokens', args=[csn1_queue.id]),
                {'patientReference': 'PAT-CROSS-2', 'priority': 'NORMAL'},
                content_type='application/json',
                **nd_nurse,
            ).status_code,
            403,
        )

    def test_seed_maharashtra_demo_is_strictly_additive_and_never_overwrites_or_promotes(self):
        # Edit hosp-csn-001 profile, hold a bed, and change nurse_csn001 password
        admin_headers = self._auth('admin_csn001')
        patch_res = self.client.patch(
            reverse('hospital-profile', args=['hosp-csn-001']),
            {
                'name': 'Custom Edited MH Demo Hospital',
                'avgOpdWaitMins': 41,
            },
            content_type='application/json',
            **admin_headers,
        )
        self.assertEqual(patch_res.status_code, 200)

        bed = Bed.objects.filter(
            ward__hospital__code='hosp-csn-001', status=Bed.BedStatus.AVAILABLE
        ).first()
        nurse_headers = self._auth('nurse_csn001')
        hold_res = self.client.post(reverse('bed-hold', args=[bed.id]), **nurse_headers)
        self.assertEqual(hold_res.status_code, 200)

        user_model = get_user_model()
        nurse_user = user_model.objects.get(username='nurse_csn001')
        custom_password = 'Custom-Rotated-Password-7!'
        nurse_user.set_password(custom_password)
        nurse_user.save(update_fields=['password'])

        # Record counts & snapshots before re-running seed
        audit_count_before = AuditEvent.objects.count()
        bed_before = Bed.objects.get(id=bed.id)
        hosp_before = Hospital.objects.get(code='hosp-csn-001')

        # Create a PublicUserProfile occupying a reserved demo username -> must never be promoted
        pub_user = user_model.objects.create_user(
            username='admin_csn001_conflict_probe',
            password='Public-Password-99!',
            is_staff=False,
            is_superuser=False,
        )
        PublicUserProfile.objects.create(
            user=pub_user,
            saved_city='Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
        )

        # Re-run additive seed command a SECOND time
        seed_test_data('seed_maharashtra_demo')

        hosp_after = Hospital.objects.get(code='hosp-csn-001')
        bed_after = Bed.objects.get(id=bed.id)
        nurse_user.refresh_from_db()

        self.assertEqual(hosp_after.name, 'Custom Edited MH Demo Hospital')
        self.assertEqual(hosp_after.avg_opd_wait_mins, 41)
        self.assertEqual(hosp_after.city_id, hosp_before.city_id)
        self.assertEqual(bed_after.status, Bed.BedStatus.HELD)
        self.assertEqual(bed_after.version, bed_before.version)
        self.assertTrue(nurse_user.check_password(custom_password))
        self.assertEqual(AuditEvent.objects.count(), audit_count_before)
        self.assertFalse(StaffProfile.objects.filter(user=pub_user).exists())
        self.assertTrue(PublicUserProfile.objects.filter(user=pub_user).exists())

        # Anti-promotion guard when an actual seeded username is occupied by PublicUserProfile
        user_model.objects.filter(username='admin_csn001').delete()
        blocker = user_model.objects.create_user(
            username='admin_csn001',
            password='Public-Blocker-Password-9!',
            is_staff=False,
            is_superuser=False,
        )
        PublicUserProfile.objects.create(user=blocker, saved_city='New Delhi')
        seed_test_data('seed_maharashtra_demo')
        self.assertFalse(StaffProfile.objects.filter(user=blocker).exists())
        self.assertTrue(PublicUserProfile.objects.filter(user=blocker).exists())


class MultiCityStep2B1Tests(TestCase):
    def setUp(self):
        cache.clear()
        self.login_url = reverse('auth-login')
        self.cities_url = reverse('public-cities')
        self.availability_url = reverse('city-availability')
        self.signup_url = reverse('auth-signup')
        self.demo_password = TEST_PASSWORD

    def tearDown(self):
        cache.clear()

    def _auth(self, username, password=None):
        res = self.client.post(
            self.login_url,
            {'username': username, 'password': password or self.demo_password},
            content_type='application/json',
        )
        self.assertEqual(res.status_code, 200, res.content)
        return {'HTTP_AUTHORIZATION': f"Bearer {res.json()['access']}"}

    def test_fresh_db_seed_multi_city_demo_and_aliases_including_mismatched_state(self):
        seed_test_data('seed_multi_city_demo')

        self.assertEqual(Hospital.objects.count(), 8)
        self.assertEqual(Ward.objects.count(), 24)
        self.assertEqual(StaffProfile.objects.count(), 8)
        self.assertEqual(OpdQueue.objects.count(), 8)
        self.assertEqual(OpdToken.objects.count(), 12)

        with self.assertNumQueries(1):
            cities_res = self.client.get(self.cities_url)
        self.assertEqual(cities_res.status_code, 200)
        body = cities_res.json()
        self.assertEqual(
            [item['cityId'] for item in body['cityOptions']],
            ['bengaluru-ka', 'jammu-jk', 'mumbai-mh', 'srinagar-jk'],
        )

        # Aliases including Bangalore + state-aware matching
        alias_expectations = [
            ({'city': 'Srinagar'}, ['hosp-sgr-001', 'hosp-sgr-002']),
            ({'city': 'srinagar, j&k'}, ['hosp-sgr-001', 'hosp-sgr-002']),
            ({'city': 'Jammu, Jammu and Kashmir'}, ['hosp-jmu-001', 'hosp-jmu-002']),
            ({'city': 'jammu (jk)'}, ['hosp-jmu-001', 'hosp-jmu-002']),
            ({'city': 'Mumbai, MH'}, ['hosp-mum-001', 'hosp-mum-002']),
            ({'city': 'Bangalore'}, ['hosp-blr-001', 'hosp-blr-002']),
            ({'city': '  BANGALORE,   Karnataka  '}, ['hosp-blr-001', 'hosp-blr-002']),
            ({'cityId': 'bengaluru-ka'}, ['hosp-blr-001', 'hosp-blr-002']),
        ]
        for params, expected_ids in alias_expectations:
            with self.assertNumQueries(1):
                res = self.client.get(self.availability_url, params)
            self.assertEqual(res.status_code, 200, params)
            self.assertEqual([h['id'] for h in res.json()['hospitals']], expected_ids)

        # Mismatched city+state must NOT silently match another state's city
        for mismatched in ('Bengaluru, Maharashtra', 'Srinagar, Karnataka', 'Mumbai, Bihar'):
            res = self.client.get(self.availability_url, {'city': mismatched})
            self.assertEqual(res.status_code, 200, mismatched)
            self.assertEqual(res.json()['hospitals'], [])
            self.assertIsNone(res.json()['updatedAt'])

        # Unqualified Aurangabad must still return 400 CITY_AMBIGUOUS with both choices
        ambig = self.client.get(self.availability_url, {'city': 'Aurangabad'})
        self.assertEqual(ambig.status_code, 400)
        self.assertEqual(ambig.json()['code'], 'CITY_AMBIGUOUS')
        self.assertEqual(
            [c['cityId'] for c in ambig.json()['candidates']],
            ['chhatrapati-sambhajinagar-mh', 'aurangabad-br'],
        )

        # Hospital profile returns cityId alongside canonical city name
        blr_admin = self._auth('admin_blr001')
        profile_res = self.client.get(
            reverse('hospital-profile', args=['hosp-blr-001']),
            **blr_admin,
        )
        self.assertEqual(profile_res.status_code, 200)
        self.assertEqual(profile_res.json()['cityId'], 'bengaluru-ka')
        self.assertEqual(profile_res.json()['city'], 'Bengaluru, Karnataka')

        # Signup canonicalizes Bangalore alias -> Bengaluru, Karnataka
        signup_res = self.client.post(
            self.signup_url,
            {
                'username': 'blr_alias_public_user',
                'password': 'Strong-Password-99!',
                'passwordConfirm': 'Strong-Password-99!',
                'city': 'Bangalore',
            },
            content_type='application/json',
        )
        self.assertEqual(signup_res.status_code, 201)
        self.assertEqual(signup_res.json()['savedCity'], 'Bengaluru, Karnataka')

    def test_existing_data_db_seed_twice_is_idempotent_and_preserves_edits(self):
        seed_test_data('seed_caregrid')
        seed_test_data('seed_maharashtra_demo')
        seed_test_data('seed_multi_city_demo')

        # Total: 5 (ND) + 2 (CSN MH) + 8 (4 new cities) = 15 hospitals
        self.assertEqual(Hospital.objects.count(), 15)
        counts_after_first = (
            Hospital.objects.count(),
            Ward.objects.count(),
            Bed.objects.count(),
            StaffProfile.objects.count(),
            OpdQueue.objects.count(),
            OpdToken.objects.count(),
        )

        # Manually edit a hospital name, hold a bed, and rotate a staff password
        blr_admin = self._auth('admin_blr001')
        patch_res = self.client.patch(
            reverse('hospital-profile', args=['hosp-blr-001']),
            {'name': 'Edited Bengaluru Demo Campus', 'avgOpdWaitMins': 44},
            content_type='application/json',
            **blr_admin,
        )
        self.assertEqual(patch_res.status_code, 200)

        bed = Bed.objects.filter(
            ward__hospital__code='hosp-blr-001', status=Bed.BedStatus.AVAILABLE
        ).first()
        blr_nurse = self._auth('nurse_blr001')
        hold_res = self.client.post(reverse('bed-hold', args=[bed.id]), **blr_nurse)
        self.assertEqual(hold_res.status_code, 200)

        user_model = get_user_model()
        nurse_user = user_model.objects.get(username='nurse_blr001')
        rotated_pw = 'Rotated-Blr-Password-9!'
        nurse_user.set_password(rotated_pw)
        nurse_user.save(update_fields=['password'])

        audit_before = AuditEvent.objects.count()

        # Run seed_multi_city_demo a SECOND time
        seed_test_data('seed_multi_city_demo')

        counts_after_second = (
            Hospital.objects.count(),
            Ward.objects.count(),
            Bed.objects.count(),
            StaffProfile.objects.count(),
            OpdQueue.objects.count(),
            OpdToken.objects.count(),
        )
        self.assertEqual(counts_after_second, counts_after_first)
        hosp = Hospital.objects.get(code='hosp-blr-001')
        self.assertEqual(hosp.name, 'Edited Bengaluru Demo Campus')
        self.assertEqual(hosp.avg_opd_wait_mins, 44)
        bed.refresh_from_db()
        self.assertEqual(bed.status, Bed.BedStatus.HELD)
        nurse_user.refresh_from_db()
        self.assertTrue(nurse_user.check_password(rotated_pw))
        self.assertEqual(AuditEvent.objects.count(), audit_before)

    def test_seed_conflicts_raise_command_error_without_partial_writes(self):
        # 1. Pre-existing hospital code with a different city_id
        Hospital.objects.create(
            code='hosp-mum-001',
            name='Wrong City Existing Hospital',
            area='Existing Area',
            city='New Delhi',
            city_id='new-delhi',
            distance_km=Decimal('3.00'),
            emergency_phone='+91-000-000-9901',
            avg_opd_wait_mins=10,
            is_active=True,
        )
        with self.assertRaises(CommandError):
            seed_test_data('seed_multi_city_demo')
        self.assertEqual(Hospital.objects.count(), 1)
        self.assertEqual(StaffProfile.objects.count(), 0)
        Hospital.objects.filter(code='hosp-mum-001').delete()

        # 2. Pre-existing hospital code with a blank city_id must ALSO conflict
        Hospital.objects.create(
            code='hosp-mum-001',
            name='Blank CityId Existing Hospital',
            area='Existing Area',
            city='Aurangabad',  # ambiguous -> auto city_id stays blank ''
            city_id='',
            distance_km=Decimal('3.00'),
            emergency_phone='+91-000-000-9902',
            avg_opd_wait_mins=10,
            is_active=True,
        )
        with self.assertRaises(CommandError):
            seed_test_data('seed_multi_city_demo')
        self.assertEqual(Hospital.objects.count(), 1)
        self.assertEqual(StaffProfile.objects.count(), 0)
        Hospital.objects.filter(code='hosp-mum-001').delete()

        # 3. Pre-existing username with a PublicUserProfile
        user_model = get_user_model()
        pub_user = user_model.objects.create_user(
            username='admin_sgr001',
            password='Public-Conflict-Password-9!',
        )
        PublicUserProfile.objects.create(user=pub_user, saved_city='New Delhi')
        with self.assertRaises(CommandError):
            seed_test_data('seed_multi_city_demo')
        self.assertEqual(Hospital.objects.count(), 0)
        self.assertFalse(StaffProfile.objects.filter(user=pub_user).exists())
        pub_user.delete()

        # 4. Pre-existing username assigned to another hospital
        other_hosp = Hospital.objects.create(
            code='hosp-other-001',
            name='Unrelated Hospital',
            area='Other',
            city='Pune',
            city_id='pune',
            distance_km=Decimal('1.00'),
            emergency_phone='+91-000-000-9903',
            avg_opd_wait_mins=15,
            is_active=True,
        )
        other_user = user_model.objects.create_user(
            username='nurse_jmu001',
            password='Other-Hospital-Password-9!',
        )
        StaffProfile.objects.create(
            user=other_user,
            role=StaffProfile.Role.TRIAGE_NURSE,
            hospital=other_hosp,
        )
        with self.assertRaises(CommandError):
            seed_test_data('seed_multi_city_demo')
        self.assertEqual(Hospital.objects.count(), 1)
        self.assertEqual(StaffProfile.objects.get(user=other_user).hospital_id, other_hosp.id)

    def test_cross_hospital_isolation_within_newly_seeded_city(self):
        seed_test_data('seed_multi_city_demo')
        mum_hosp2_bed = Bed.objects.filter(
            ward__hospital__code='hosp-mum-002', status=Bed.BedStatus.AVAILABLE
        ).first()
        sgr_hosp1_bed = Bed.objects.filter(
            ward__hospital__code='hosp-sgr-001', status=Bed.BedStatus.AVAILABLE
        ).first()

        mum_nurse = self._auth('nurse_mum001')
        self.assertEqual(
            self.client.get(reverse('hospital-beds', args=['hosp-mum-002']), **mum_nurse).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(reverse('bed-hold', args=[mum_hosp2_bed.id]), **mum_nurse).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(reverse('bed-hold', args=[sgr_hosp1_bed.id]), **mum_nurse).status_code,
            403,
        )
