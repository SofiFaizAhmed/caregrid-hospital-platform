import os
import sys
from decimal import Decimal

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from core.cities import CANONICAL_CITIES_BY_ID
from core.management.commands.seed_caregrid import (
    LOCAL_FALLBACK_DEMO_PASSWORD,
    MIN_HOSTED_PASSWORD_LENGTH,
)
from core.models import (
    Bed,
    Hospital,
    OpdQueue,
    OpdToken,
    PublicUserProfile,
    StaffProfile,
    Ward,
)

MULTI_CITY_PASSWORD_ENV_VARS = (
    'CAREGRID_DEMO_NURSE_PASSWORD',
    'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
)

WARD_META = {
    Ward.WardType.ICU: ('ICU Ward', 'ICU'),
    Ward.WardType.HDU: ('HDU Ward', 'HDU'),
    Ward.WardType.GENERAL: ('General Ward', 'GEN'),
}

# Strictly fictional hospitals, synthetic city coordinates, and non-dialable placeholder contacts.
MULTI_CITY_DEMO_HOSPITALS = (
    {
        'code': 'hosp-sgr-001',
        'name': 'CareGrid Demo — Dal Lake Campus (Srinagar)',
        'area': 'Central Demo Sector',
        'city_id': 'srinagar-jk',
        'distance_km': Decimal('2.10'),
        'latitude': Decimal('34.083656'),
        'longitude': Decimal('74.797371'),
        'emergency_phone': '+91-000-000-3001',
        'avg_opd_wait_mins': 22,
        'beds': {
            Ward.WardType.ICU: (4, 10),
            Ward.WardType.HDU: (5, 10),
            Ward.WardType.GENERAL: (18, 40),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-S1GR-4N2K', 1, 'GEN-001', 'PAT-SGR-DEMO-101', OpdToken.Status.CALLED),
                ('CG-S2GR-8M5P', 2, 'GEN-002', 'PAT-SGR-DEMO-102', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-sgr-002',
        'name': 'CareGrid Demo — Valley West Campus (Srinagar)',
        'area': 'West Demo Sector',
        'city_id': 'srinagar-jk',
        'distance_km': Decimal('4.40'),
        'latitude': Decimal('34.091200'),
        'longitude': Decimal('74.772100'),
        'emergency_phone': '+91-000-000-3002',
        'avg_opd_wait_mins': 29,
        'beds': {
            Ward.WardType.ICU: (2, 8),
            Ward.WardType.HDU: (3, 8),
            Ward.WardType.GENERAL: (12, 30),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-S3GR-5V7Q', 1, 'GEN-001', 'PAT-SGR-DEMO-201', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-jmu-001',
        'name': 'CareGrid Demo — Tawi Central Campus (Jammu)',
        'area': 'Central Demo Sector',
        'city_id': 'jammu-jk',
        'distance_km': Decimal('1.80'),
        'latitude': Decimal('32.726602'),
        'longitude': Decimal('74.857026'),
        'emergency_phone': '+91-000-000-3003',
        'avg_opd_wait_mins': 19,
        'beds': {
            Ward.WardType.ICU: (3, 10),
            Ward.WardType.HDU: (4, 10),
            Ward.WardType.GENERAL: (16, 40),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-J1MU-6K3R', 1, 'GEN-001', 'PAT-JMU-DEMO-101', OpdToken.Status.CALLED),
                ('CG-J2MU-9W4T', 2, 'GEN-002', 'PAT-JMU-DEMO-102', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-jmu-002',
        'name': 'CareGrid Demo — South Demo Campus (Jammu)',
        'area': 'South Demo Sector',
        'city_id': 'jammu-jk',
        'distance_km': Decimal('5.10'),
        'latitude': Decimal('32.699400'),
        'longitude': Decimal('74.872200'),
        'emergency_phone': '+91-000-000-3004',
        'avg_opd_wait_mins': 26,
        'beds': {
            Ward.WardType.ICU: (2, 8),
            Ward.WardType.HDU: (3, 8),
            Ward.WardType.GENERAL: (14, 30),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-J3MU-3P8V', 1, 'GEN-001', 'PAT-JMU-DEMO-201', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-mum-001',
        'name': 'CareGrid Demo — Harbor Central Campus (Mumbai)',
        'area': 'Central Demo Sector',
        'city_id': 'mumbai-mh',
        'distance_km': Decimal('2.50'),
        'latitude': Decimal('19.075984'),
        'longitude': Decimal('72.877656'),
        'emergency_phone': '+91-000-000-3005',
        'avg_opd_wait_mins': 31,
        'beds': {
            Ward.WardType.ICU: (5, 12),
            Ward.WardType.HDU: (6, 12),
            Ward.WardType.GENERAL: (22, 50),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-M1UM-7R2N', 1, 'GEN-001', 'PAT-MUM-DEMO-101', OpdToken.Status.CALLED),
                ('CG-M2UM-4F9H', 2, 'GEN-002', 'PAT-MUM-DEMO-102', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-mum-002',
        'name': 'CareGrid Demo — Coastal West Campus (Mumbai)',
        'area': 'West Demo Sector',
        'city_id': 'mumbai-mh',
        'distance_km': Decimal('6.00'),
        'latitude': Decimal('19.113645'),
        'longitude': Decimal('72.869734'),
        'emergency_phone': '+91-000-000-3006',
        'avg_opd_wait_mins': 37,
        'beds': {
            Ward.WardType.ICU: (2, 10),
            Ward.WardType.HDU: (4, 10),
            Ward.WardType.GENERAL: (15, 36),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-M3UM-8T6C', 1, 'GEN-001', 'PAT-MUM-DEMO-201', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-blr-001',
        'name': 'CareGrid Demo — Garden Central Campus (Bengaluru)',
        'area': 'Central Demo Sector',
        'city_id': 'bengaluru-ka',
        'distance_km': Decimal('2.20'),
        'latitude': Decimal('12.971599'),
        'longitude': Decimal('77.594563'),
        'emergency_phone': '+91-000-000-3007',
        'avg_opd_wait_mins': 24,
        'beds': {
            Ward.WardType.ICU: (5, 12),
            Ward.WardType.HDU: (5, 10),
            Ward.WardType.GENERAL: (20, 44),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-B1LR-5D9Y', 1, 'GEN-001', 'PAT-BLR-DEMO-101', OpdToken.Status.CALLED),
                ('CG-B2LR-2G7J', 2, 'GEN-002', 'PAT-BLR-DEMO-102', OpdToken.Status.WAITING),
            ),
        },
    },
    {
        'code': 'hosp-blr-002',
        'name': 'CareGrid Demo — Tech Park Campus (Bengaluru)',
        'area': 'East Demo Sector',
        'city_id': 'bengaluru-ka',
        'distance_km': Decimal('5.70'),
        'latitude': Decimal('12.969819'),
        'longitude': Decimal('77.749972'),
        'emergency_phone': '+91-000-000-3008',
        'avg_opd_wait_mins': 33,
        'beds': {
            Ward.WardType.ICU: (3, 10),
            Ward.WardType.HDU: (4, 10),
            Ward.WardType.GENERAL: (16, 36),
        },
        'queue': {
            'code': 'GEN-OPD',
            'name': 'General Medicine OPD',
            'tokens': (
                ('CG-B3LR-9K4S', 1, 'GEN-001', 'PAT-BLR-DEMO-201', OpdToken.Status.WAITING),
            ),
        },
    },
)

MULTI_CITY_DEMO_STAFF = (
    {
        'username': 'nurse_sgr001',
        'email': 'nurse.sgr001@caregrid.demo',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-sgr-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_sgr001',
        'email': 'admin.sgr001@caregrid.demo',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-sgr-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
    {
        'username': 'nurse_jmu001',
        'email': 'nurse.jmu001@caregrid.demo',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-jmu-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_jmu001',
        'email': 'admin.jmu001@caregrid.demo',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-jmu-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
    {
        'username': 'nurse_mum001',
        'email': 'nurse.mum001@caregrid.demo',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-mum-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_mum001',
        'email': 'admin.mum001@caregrid.demo',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-mum-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
    {
        'username': 'nurse_blr001',
        'email': 'nurse.blr001@caregrid.demo',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-blr-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_blr001',
        'email': 'admin.blr001@caregrid.demo',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-blr-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
)


class Command(BaseCommand):
    help = (
        'Additively seed fictional demo hospitals, wards, beds, OPD queues, and staff '
        'for Srinagar, Jammu, Mumbai, and Bengaluru without overwriting existing records.'
    )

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

    def _resolve_passwords(self, *, strict: bool) -> tuple[dict[str, str], bool]:
        if strict:
            values = {}
            missing = []
            for env_name in MULTI_CITY_PASSWORD_ENV_VARS:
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
            if len(set(values.values())) != len(MULTI_CITY_PASSWORD_ENV_VARS):
                raise CommandError(
                    'CAREGRID_DEMO_NURSE_PASSWORD and '
                    'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD must be distinct.'
                )
            return values, False

        shared_env = os.environ.get('CAREGRID_DEMO_PASSWORD', '').strip()
        used_fallback = False
        values = {}
        for env_name in MULTI_CITY_PASSWORD_ENV_VARS:
            raw = os.environ.get(env_name, '').strip()
            if raw:
                values[env_name] = raw
            elif shared_env:
                values[env_name] = shared_env
            else:
                values[env_name] = LOCAL_FALLBACK_DEMO_PASSWORD
                used_fallback = True
        return values, used_fallback

    def _preflight_conflicts(self, user_model) -> None:
        """Fail cleanly with CommandError before any write if a target code or user conflicts."""
        existing_hospitals = {}
        for entry in MULTI_CITY_DEMO_HOSPITALS:
            existing = Hospital.objects.filter(code=entry['code']).first()
            if existing is None:
                continue
            existing_hospitals[entry['code']] = existing
            if existing.city_id != entry['city_id']:
                raise CommandError(
                    f"Conflict detected for hospital code '{entry['code']}': "
                    f"expected city_id '{entry['city_id']}', found '{existing.city_id or '(blank)'}'. "
                    'Aborting with zero changes.'
                )

        for staff in MULTI_CITY_DEMO_STAFF:
            existing_user = user_model.objects.filter(
                username=staff['username']
            ).first()
            if existing_user is None:
                continue
            if PublicUserProfile.objects.filter(user=existing_user).exists():
                raise CommandError(
                    f"Conflict detected for username '{staff['username']}': "
                    'existing account has a PublicUserProfile and cannot be promoted. '
                    'Aborting with zero changes.'
                )
            existing_staff = StaffProfile.objects.filter(user=existing_user).select_related('hospital').first()
            if existing_staff is None:
                raise CommandError(
                    f"Conflict detected for username '{staff['username']}': "
                    'existing account has no StaffProfile. Aborting with zero changes.'
                )
            if existing_staff.role != staff['role']:
                raise CommandError(
                    f"Conflict detected for username '{staff['username']}': "
                    f"expected role '{staff['role']}', found '{existing_staff.role}'. "
                    'Aborting with zero changes.'
                )
            target_hospital = existing_hospitals.get(staff['hospital_code'])
            if (
                existing_staff.hospital is None
                or existing_staff.hospital.code != staff['hospital_code']
                or (target_hospital is not None and existing_staff.hospital_id != target_hospital.id)
            ):
                found_code = (
                    existing_staff.hospital.code
                    if existing_staff.hospital is not None
                    else '(none)'
                )
                raise CommandError(
                    f"Conflict detected for username '{staff['username']}': "
                    f"expected hospital '{staff['hospital_code']}', found '{found_code}'. "
                    'Aborting with zero changes.'
                )

    def handle(self, *args, **options):
        running_tests = any(arg in ('test', 'pytest') for arg in sys.argv)
        strict_passwords = bool(options.get('require_env_passwords')) or (
            not settings.DEBUG and not running_tests
        )
        role_passwords, used_fallback = self._resolve_passwords(strict=strict_passwords)

        user_model = get_user_model()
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

        with transaction.atomic():
            # Abort with zero writes if any target hospital code or demo username conflicts.
            self._preflight_conflicts(user_model)

            for entry in MULTI_CITY_DEMO_HOSPITALS:
                canonical = CANONICAL_CITIES_BY_ID[entry['city_id']]
                hospital, hospital_created = Hospital.objects.get_or_create(
                    code=entry['code'],
                    defaults={
                        'name': entry['name'],
                        'area': entry['area'],
                        'city': canonical.name,
                        'city_id': canonical.city_id,
                        'distance_km': entry['distance_km'],
                        'latitude': entry['latitude'],
                        'longitude': entry['longitude'],
                        'emergency_phone': entry['emergency_phone'],
                        'avg_opd_wait_mins': entry['avg_opd_wait_mins'],
                        'is_active': True,
                    },
                )
                hospitals_by_code[hospital.code] = hospital
                if hospital_created:
                    created_hospitals += 1

                for ward_type, (available_count, total_count) in entry['beds'].items():
                    ward_name, prefix = WARD_META[ward_type]
                    ward, ward_created = Ward.objects.get_or_create(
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

            for staff in MULTI_CITY_DEMO_STAFF:
                assigned_hospital = hospitals_by_code[staff['hospital_code']]
                existing_user = user_model.objects.filter(
                    username=staff['username']
                ).first()
                if existing_user is not None:
                    # Preflight already verified role & hospital scope; leave password untouched.
                    users_by_username[existing_user.username] = existing_user
                    continue

                user = user_model.objects.create_user(
                    username=staff['username'],
                    email=staff['email'],
                    password=role_passwords[staff['password_env']],
                    is_staff=False,
                    is_superuser=False,
                )
                StaffProfile.objects.create(
                    user=user,
                    role=staff['role'],
                    hospital=assigned_hospital,
                )
                users_by_username[user.username] = user
                created_users += 1

            for entry in MULTI_CITY_DEMO_HOSPITALS:
                hospital = hospitals_by_code[entry['code']]
                queue_spec = entry['queue']
                max_seq = max((t[1] for t in queue_spec['tokens']), default=0)
                queue, queue_created = OpdQueue.objects.get_or_create(
                    hospital=hospital,
                    code=queue_spec['code'],
                    defaults={
                        'name': queue_spec['name'],
                        'is_active': True,
                        'last_token_seq': max_seq,
                    },
                )
                if queue_created:
                    created_queues += 1

                creator = users_by_username.get(
                    f"nurse_{entry['code'].split('-')[1]}001"
                )
                for tracking_code, seq, display_number, patient_ref, tok_status in queue_spec['tokens']:
                    is_called = tok_status == OpdToken.Status.CALLED
                    _, token_created = OpdToken.objects.get_or_create(
                        tracking_code=tracking_code,
                        defaults={
                            'queue': queue,
                            'service_date': today,
                            'sequence_number': seq,
                            'display_number': display_number,
                            'patient_reference': patient_ref,
                            'priority': OpdToken.Priority.NORMAL,
                            'status': tok_status,
                            'missed_call_count': 0,
                            'created_by': creator,
                            'updated_by': creator,
                            'called_at': now if is_called else None,
                        },
                    )
                    if token_created:
                        created_tokens += 1

        if used_fallback and created_users > 0:
            self.stdout.write(
                self.style.WARNING(
                    'Multi-city demo staff created with local development fallback password.'
                )
            )

        self.stdout.write(
            self.style.SUCCESS(
                f'Additive multi-city seed complete: created {created_hospitals} hospitals, '
                f'{created_wards} wards, {created_beds} beds, {created_users} staff users, '
                f'{created_queues} OPD queues, {created_tokens} OPD tokens.'
            )
        )
