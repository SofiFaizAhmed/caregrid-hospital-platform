import os
import sys
from decimal import Decimal

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from core.models import Bed, Hospital, OpdQueue, OpdToken, PublicUserProfile, StaffProfile, Ward

# Exact initial hospital and bed counts aligned with public-status-portal/src/data/mockData.js
SEED_HOSPITALS = [
    {
        'code': 'hosp-001',
        'name': 'City General Hospital',
        'area': 'Central District',
        'city': 'New Delhi',
        'distance_km': Decimal('2.40'),
        'latitude': Decimal('28.613939'),
        'longitude': Decimal('77.209021'),
        'emergency_phone': '+91-11-2300-1001',
        'avg_opd_wait_mins': 22,
        'beds': {
            Ward.WardType.ICU: (6, 20),
            Ward.WardType.HDU: (6, 15),
            Ward.WardType.GENERAL: (28, 120),
        },
    },
    {
        'code': 'hosp-002',
        'name': 'Northside Trauma & Care Center',
        'area': 'North District',
        'city': 'New Delhi',
        'distance_km': Decimal('4.80'),
        'latitude': Decimal('28.704060'),
        'longitude': Decimal('77.102493'),
        'emergency_phone': '+91-11-2300-1002',
        'avg_opd_wait_mins': 38,
        'beds': {
            Ward.WardType.ICU: (3, 15),
            Ward.WardType.HDU: (4, 12),
            Ward.WardType.GENERAL: (19, 95),
        },
    },
    {
        'code': 'hosp-003',
        'name': 'East Metro Medical Institute',
        'area': 'East District',
        'city': 'New Delhi',
        'distance_km': Decimal('6.10'),
        'latitude': Decimal('28.627948'),
        'longitude': Decimal('77.295341'),
        'emergency_phone': '+91-11-2300-1003',
        'avg_opd_wait_mins': 54,
        'beds': {
            Ward.WardType.ICU: (0, 18),
            Ward.WardType.HDU: (2, 14),
            Ward.WardType.GENERAL: (11, 110),
        },
    },
    {
        'code': 'hosp-004',
        'name': 'Westridge Civil Hospital',
        'area': 'West District',
        'city': 'New Delhi',
        'distance_km': Decimal('5.30'),
        'latitude': Decimal('28.651950'),
        'longitude': Decimal('77.089500'),
        'emergency_phone': '+91-11-2300-1004',
        'avg_opd_wait_mins': 18,
        'beds': {
            Ward.WardType.ICU: (8, 24),
            Ward.WardType.HDU: (9, 20),
            Ward.WardType.GENERAL: (42, 150),
        },
    },
    {
        'code': 'hosp-005',
        'name': 'South Park Specialty Hospital',
        'area': 'South District',
        'city': 'New Delhi',
        'distance_km': Decimal('7.50'),
        'latitude': Decimal('28.524476'),
        'longitude': Decimal('77.185524'),
        'emergency_phone': '+91-11-2300-1005',
        'avg_opd_wait_mins': 46,
        'beds': {
            Ward.WardType.ICU: (2, 16),
            Ward.WardType.HDU: (3, 10),
            Ward.WardType.GENERAL: (14, 80),
        },
    },
]

WARD_META = {
    Ward.WardType.ICU: ('ICU Ward', 'ICU'),
    Ward.WardType.HDU: ('HDU Ward', 'HDU'),
    Ward.WardType.GENERAL: ('General Ward', 'GEN'),
}

DEMO_STAFF_USERS = [
    {
        'username': 'nurse_hosp001',
        'email': 'nurse.hosp001@caregrid.local',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'nurse_hosp002',
        'email': 'nurse.hosp002@caregrid.local',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-002',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_hosp001',
        'email': 'admin.hosp001@caregrid.local',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
    {
        'username': 'city_admin',
        'email': 'city.admin@caregrid.local',
        'role': StaffProfile.Role.CITY_AUTHORITY,
        'hospital_code': None,
        'password_env': 'CAREGRID_DEMO_CITY_ADMIN_PASSWORD',
    },
]

MIN_HOSTED_PASSWORD_LENGTH = 12
PRIVILEGED_PASSWORD_ENV_VARS = (
    'CAREGRID_DEMO_NURSE_PASSWORD',
    'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    'CAREGRID_DEMO_CITY_ADMIN_PASSWORD',
)

LOCAL_FALLBACK_DEMO_PASSWORD = 'CareGrid-Local-Dev-2026!'

SEED_OPD_QUEUES = [
    {
        'hospital_code': 'hosp-001',
        'code': 'GEN-OPD',
        'name': 'General Medicine OPD',
        'tokens': [
            {
                'seq': 1,
                'display_number': 'GEN-001',
                'tracking_code': 'CG-7K4M-9P2X',
                'patient_reference': 'PAT-OPD-101',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.IN_CONSULTATION,
                'missed_call_count': 0,
            },
            {
                'seq': 2,
                'display_number': 'GEN-002',
                'tracking_code': 'CG-3R8N-5V6T',
                'patient_reference': 'PAT-OPD-102',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.CALLED,
                'missed_call_count': 0,
            },
            {
                'seq': 3,
                'display_number': 'GEN-003',
                'tracking_code': 'CG-6W2Y-4B9H',
                'patient_reference': 'PAT-OPD-103',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.TEMPORARILY_UNAVAILABLE,
                'missed_call_count': 1,
            },
            {
                'seq': 4,
                'display_number': 'GEN-004',
                'tracking_code': 'CG-8D5F-2J7Q',
                'patient_reference': 'PAT-OPD-104',
                'priority': OpdToken.Priority.URGENT,
                'status': OpdToken.Status.WAITING,
                'missed_call_count': 0,
            },
            {
                'seq': 5,
                'display_number': 'GEN-005',
                'tracking_code': 'CG-9Z3C-7M4K',
                'patient_reference': 'PAT-OPD-105',
                'priority': OpdToken.Priority.EMERGENCY,
                'status': OpdToken.Status.WAITING,
                'missed_call_count': 0,
            },
        ],
    },
    {
        'hospital_code': 'hosp-001',
        'code': 'CARD-OPD',
        'name': 'Cardiology OPD',
        'tokens': [
            {
                'seq': 1,
                'display_number': 'CARD-001',
                'tracking_code': 'CG-4H7P-8S2W',
                'patient_reference': 'PAT-OPD-201',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.IN_CONSULTATION,
                'missed_call_count': 0,
            },
            {
                'seq': 2,
                'display_number': 'CARD-002',
                'tracking_code': 'CG-5T9X-3N6R',
                'patient_reference': 'PAT-OPD-202',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.WAITING,
                'missed_call_count': 0,
            },
        ],
    },
    {
        'hospital_code': 'hosp-002',
        'code': 'GEN-OPD',
        'name': 'General Medicine OPD',
        'tokens': [
            {
                'seq': 1,
                'display_number': 'GEN-001',
                'tracking_code': 'CG-2Q6B-9F8D',
                'patient_reference': 'PAT-OPD-301',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.CALLED,
                'missed_call_count': 0,
            },
            {
                'seq': 2,
                'display_number': 'GEN-002',
                'tracking_code': 'CG-7V4L-5Y3G',
                'patient_reference': 'PAT-OPD-302',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.WAITING,
                'missed_call_count': 0,
            },
        ],
    },
]


class Command(BaseCommand):
    help = 'Idempotently seed CareGrid hospitals, wards, beds, demo staff users, and OPD queues.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--require-env-passwords',
            action='store_true',
            help=(
                'Require distinct, strong role-specific password env vars and reject '
                'local fallback passwords. Automatically enforced when DEBUG=False '
                'outside automated tests.'
            ),
        )

    def _resolve_role_passwords(self, *, strict: bool) -> tuple[dict[str, str], bool]:
        if strict:
            values = {}
            missing = []
            for env_name in PRIVILEGED_PASSWORD_ENV_VARS:
                raw = os.environ.get(env_name, '').strip()
                if not raw:
                    missing.append(env_name)
                    continue
                if raw == LOCAL_FALLBACK_DEMO_PASSWORD:
                    raise CommandError(
                        f'{env_name} must not match the local development fallback password.'
                    )
                if len(raw) < MIN_HOSTED_PASSWORD_LENGTH:
                    raise CommandError(
                        f'{env_name} must be at least {MIN_HOSTED_PASSWORD_LENGTH} characters.'
                    )
                values[env_name] = raw

            if missing:
                raise CommandError(
                    'Missing required password environment variable(s): '
                    + ', '.join(missing)
                    + '.'
                )

            if len(set(values.values())) != len(PRIVILEGED_PASSWORD_ENV_VARS):
                raise CommandError(
                    'CAREGRID_DEMO_NURSE_PASSWORD, CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD, '
                    'and CAREGRID_DEMO_CITY_ADMIN_PASSWORD must all be distinct.'
                )
            return values, False

        shared_env = os.environ.get('CAREGRID_DEMO_PASSWORD', '').strip()
        used_fallback = False
        values = {}
        for env_name in PRIVILEGED_PASSWORD_ENV_VARS:
            raw = os.environ.get(env_name, '').strip()
            if raw:
                values[env_name] = raw
            elif shared_env:
                values[env_name] = shared_env
            else:
                values[env_name] = LOCAL_FALLBACK_DEMO_PASSWORD
                used_fallback = True
        return values, used_fallback

    def handle(self, *args, **options):
        running_tests = any(arg in ('test', 'pytest') for arg in sys.argv)
        strict_passwords = bool(options.get('require_env_passwords')) or (
            not settings.DEBUG and not running_tests
        )
        # Validate password policy BEFORE opening any DB transaction or mutating records.
        role_passwords, used_fallback = self._resolve_role_passwords(
            strict=strict_passwords
        )

        created_hospitals = 0
        created_wards = 0
        created_beds = 0
        created_users = 0
        created_queues = 0
        created_tokens = 0
        hospitals_by_code = {}
        users_by_username = {}
        today = timezone.localdate()
        now = timezone.now()

        user_model = get_user_model()

        with transaction.atomic():
            for entry in SEED_HOSPITALS:
                hospital_defaults = {
                    'name': entry['name'],
                    'area': entry['area'],
                    'city': entry['city'],
                    'city_id': 'new-delhi',
                    'distance_km': entry['distance_km'],
                    'latitude': entry['latitude'],
                    'longitude': entry['longitude'],
                    'emergency_phone': entry['emergency_phone'],
                    'avg_opd_wait_mins': entry['avg_opd_wait_mins'],
                    'is_active': True,
                }
                hospital, hospital_created = Hospital.objects.update_or_create(
                    code=entry['code'],
                    defaults=hospital_defaults,
                )
                hospitals_by_code[hospital.code] = hospital
                if hospital_created:
                    created_hospitals += 1

                for ward_type, (available_count, total_count) in entry['beds'].items():
                    ward_name, prefix = WARD_META[ward_type]
                    ward, ward_created = Ward.objects.update_or_create(
                        hospital=hospital,
                        name=ward_name,
                        defaults={'ward_type': ward_type},
                    )
                    if ward_created:
                        created_wards += 1

                    for index in range(1, total_count + 1):
                        bed_number = f'{prefix}-{index:03d}'
                        desired_status = (
                            Bed.BedStatus.AVAILABLE
                            if index <= available_count
                            else Bed.BedStatus.OCCUPIED
                        )
                        _, bed_created = Bed.objects.get_or_create(
                            ward=ward,
                            bed_number=bed_number,
                            defaults={'status': desired_status},
                        )
                        if bed_created:
                            created_beds += 1

            for staff in DEMO_STAFF_USERS:
                staff_password = role_passwords[staff['password_env']]
                assigned_hospital = (
                    hospitals_by_code[staff['hospital_code']]
                    if staff['hospital_code']
                    else None
                )
                existing_user = user_model.objects.filter(
                    username=staff['username']
                ).first()
                if (
                    existing_user is not None
                    and PublicUserProfile.objects.filter(user=existing_user).exists()
                ):
                    self.stdout.write(
                        self.style.WARNING(
                            f"Skipping demo staff seed for '{staff['username']}': "
                            'existing user has a PublicUserProfile and will not be promoted.'
                        )
                    )
                    continue

                if existing_user is not None:
                    existing_staff = StaffProfile.objects.filter(user=existing_user).first()
                    if existing_staff is not None and (
                        existing_staff.role != staff['role']
                        or existing_staff.hospital_id
                        != (assigned_hospital.id if assigned_hospital else None)
                    ):
                        self.stdout.write(
                            self.style.WARNING(
                                f"Skipping demo staff seed for '{staff['username']}': "
                                'existing StaffProfile has a different role or hospital scope.'
                            )
                        )
                        continue
                    user = existing_user
                    if not user.has_usable_password():
                        user.set_password(staff_password)
                        user.save(update_fields=['password'])
                else:
                    user = user_model.objects.create_user(
                        username=staff['username'],
                        email=staff['email'],
                        password=staff_password,
                        is_staff=False,
                        is_superuser=False,
                    )
                    created_users += 1
                users_by_username[user.username] = user

                StaffProfile.objects.update_or_create(
                    user=user,
                    defaults={
                        'role': staff['role'],
                        'hospital': assigned_hospital,
                    },
                )

            for queue_entry in SEED_OPD_QUEUES:
                hospital = hospitals_by_code[queue_entry['hospital_code']]
                max_seq = max((t['seq'] for t in queue_entry['tokens']), default=0)
                queue, queue_created = OpdQueue.objects.update_or_create(
                    hospital=hospital,
                    code=queue_entry['code'],
                    defaults={
                        'name': queue_entry['name'],
                        'is_active': True,
                    },
                )
                if queue_created:
                    created_queues += 1

                if queue.last_token_seq < max_seq:
                    queue.last_token_seq = max_seq
                    queue.save(update_fields=['last_token_seq', 'updated_at'])

                creator = users_by_username.get(
                    f"nurse_{queue_entry['hospital_code'].replace('-', '')}"
                )

                for token_entry in queue_entry['tokens']:
                    is_called = token_entry['status'] in (
                        OpdToken.Status.CALLED,
                        OpdToken.Status.TEMPORARILY_UNAVAILABLE,
                        OpdToken.Status.IN_CONSULTATION,
                    )
                    _, token_created = OpdToken.objects.get_or_create(
                        tracking_code=token_entry['tracking_code'],
                        defaults={
                            'queue': queue,
                            'service_date': today,
                            'sequence_number': token_entry['seq'],
                            'display_number': token_entry['display_number'],
                            'patient_reference': token_entry['patient_reference'],
                            'priority': token_entry['priority'],
                            'status': token_entry['status'],
                            'missed_call_count': token_entry['missed_call_count'],
                            'created_by': creator,
                            'updated_by': creator,
                            'called_at': now if is_called else None,
                        },
                    )
                    if token_created:
                        created_tokens += 1

        if used_fallback:
            self.stdout.write(
                self.style.WARNING(
                    'CAREGRID_DEMO_PASSWORD not set; newly created demo staff users '
                    f'use local dev password: {LOCAL_FALLBACK_DEMO_PASSWORD}'
                )
            )

        self.stdout.write(
            self.style.SUCCESS(
                f'Seed complete: created {created_hospitals} hospitals, '
                f'{created_wards} wards, {created_beds} beds, {created_users} staff users, '
                f'{created_queues} OPD queues, {created_tokens} OPD tokens '
                f'(DB totals: {Hospital.objects.count()} hospitals, '
                f'{Ward.objects.count()} wards, {Bed.objects.count()} beds, '
                f'{StaffProfile.objects.count()} staff profiles, '
                f'{OpdQueue.objects.count()} OPD queues, '
                f'{OpdToken.objects.count()} OPD tokens).'
            )
        )
