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

MH_CITY = CANONICAL_CITIES_BY_ID['chhatrapati-sambhajinagar-mh']

MAHARASHTRA_DEMO_HOSPITALS = (
    {
        'code': 'hosp-csn-001',
        'name': 'CareGrid Demo — Central Campus (Chhatrapati Sambhajinagar)',
        'area': 'Central Demo Sector',
        'city': MH_CITY.name,
        'city_id': MH_CITY.city_id,
        'distance_km': Decimal('1.90'),
        'latitude': Decimal('19.876165'),
        'longitude': Decimal('75.343314'),
        'emergency_phone': '+91-000-000-2001',
        'avg_opd_wait_mins': 20,
        'beds': {
            Ward.WardType.ICU: (4, 10),
            Ward.WardType.HDU: (5, 10),
            Ward.WardType.GENERAL: (18, 40),
        },
    },
    {
        'code': 'hosp-csn-002',
        'name': 'CareGrid Demo — West Campus (Chhatrapati Sambhajinagar)',
        'area': 'West Demo Sector',
        'city': MH_CITY.name,
        'city_id': MH_CITY.city_id,
        'distance_km': Decimal('4.20'),
        'latitude': Decimal('19.882500'),
        'longitude': Decimal('75.311200'),
        'emergency_phone': '+91-000-000-2002',
        'avg_opd_wait_mins': 28,
        'beds': {
            Ward.WardType.ICU: (2, 8),
            Ward.WardType.HDU: (3, 8),
            Ward.WardType.GENERAL: (12, 30),
        },
    },
)

WARD_META = {
    Ward.WardType.ICU: ('ICU Ward', 'ICU'),
    Ward.WardType.HDU: ('HDU Ward', 'HDU'),
    Ward.WardType.GENERAL: ('General Ward', 'GEN'),
}

MAHARASHTRA_DEMO_STAFF = (
    {
        'username': 'nurse_csn001',
        'email': 'nurse.csn001@caregrid.demo',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-csn-001',
        'password_env': 'CAREGRID_DEMO_NURSE_PASSWORD',
    },
    {
        'username': 'admin_csn001',
        'email': 'admin.csn001@caregrid.demo',
        'role': StaffProfile.Role.HOSPITAL_ADMIN,
        'hospital_code': 'hosp-csn-001',
        'password_env': 'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
    },
)

MAHARASHTRA_PASSWORD_ENV_VARS = (
    'CAREGRID_DEMO_NURSE_PASSWORD',
    'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD',
)

MAHARASHTRA_DEMO_QUEUES = (
    {
        'hospital_code': 'hosp-csn-001',
        'code': 'GEN-OPD',
        'name': 'General Medicine OPD',
        'tokens': (
            {
                'seq': 1,
                'display_number': 'GEN-001',
                'tracking_code': 'CG-M1CS-4N7R',
                'patient_reference': 'PAT-CSN-DEMO-101',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.CALLED,
            },
            {
                'seq': 2,
                'display_number': 'GEN-002',
                'tracking_code': 'CG-M2CS-8K3P',
                'patient_reference': 'PAT-CSN-DEMO-102',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.WAITING,
            },
        ),
    },
    {
        'hospital_code': 'hosp-csn-002',
        'code': 'GEN-OPD',
        'name': 'General Medicine OPD',
        'tokens': (
            {
                'seq': 1,
                'display_number': 'GEN-001',
                'tracking_code': 'CG-M3CS-5V9Q',
                'patient_reference': 'PAT-CSN-DEMO-201',
                'priority': OpdToken.Priority.NORMAL,
                'status': OpdToken.Status.WAITING,
            },
        ),
    },
)


class Command(BaseCommand):
    help = (
        'Additively seed fictional Chhatrapati Sambhajinagar (Aurangabad), Maharashtra '
        'demo hospitals, wards, beds, OPD queues, and staff without overwriting existing records.'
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
            for env_name in MAHARASHTRA_PASSWORD_ENV_VARS:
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
            if len(set(values.values())) != len(MAHARASHTRA_PASSWORD_ENV_VARS):
                raise CommandError(
                    'CAREGRID_DEMO_NURSE_PASSWORD and '
                    'CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD must be distinct.'
                )
            return values, False

        shared_env = os.environ.get('CAREGRID_DEMO_PASSWORD', '').strip()
        used_fallback = False
        values = {}
        for env_name in MAHARASHTRA_PASSWORD_ENV_VARS:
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
        # Validate password policy BEFORE opening any DB transaction.
        role_passwords, used_fallback = self._resolve_passwords(strict=strict_passwords)

        created_hospitals = 0
        created_wards = 0
        created_beds = 0
        created_users = 0
        created_queues = 0
        created_tokens = 0
        skipped_conflicts = 0

        hospitals_by_code = {}
        users_by_username = {}
        today = timezone.localdate()
        now = timezone.now()
        user_model = get_user_model()

        with transaction.atomic():
            for entry in MAHARASHTRA_DEMO_HOSPITALS:
                hospital, hospital_created = Hospital.objects.get_or_create(
                    code=entry['code'],
                    defaults={
                        'name': entry['name'],
                        'area': entry['area'],
                        'city': entry['city'],
                        'city_id': entry['city_id'],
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

            for staff in MAHARASHTRA_DEMO_STAFF:
                assigned_hospital = hospitals_by_code[staff['hospital_code']]
                existing_user = user_model.objects.filter(
                    username=staff['username']
                ).first()

                if existing_user is not None:
                    if PublicUserProfile.objects.filter(user=existing_user).exists():
                        skipped_conflicts += 1
                        self.stdout.write(
                            self.style.WARNING(
                                f"Skipping '{staff['username']}': existing user has a "
                                'PublicUserProfile and will not be promoted.'
                            )
                        )
                        continue
                    existing_staff = StaffProfile.objects.filter(user=existing_user).first()
                    if existing_staff is None or (
                        existing_staff.role != staff['role']
                        or existing_staff.hospital_id != assigned_hospital.id
                    ):
                        skipped_conflicts += 1
                        self.stdout.write(
                            self.style.WARNING(
                                f"Skipping '{staff['username']}': existing account has "
                                'a missing or different staff assignment and will not be modified.'
                            )
                        )
                        continue
                    # Preserve existing user password and StaffProfile untouched.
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

            for queue_entry in MAHARASHTRA_DEMO_QUEUES:
                hospital = hospitals_by_code[queue_entry['hospital_code']]
                max_seq = max((t['seq'] for t in queue_entry['tokens']), default=0)
                queue, queue_created = OpdQueue.objects.get_or_create(
                    hospital=hospital,
                    code=queue_entry['code'],
                    defaults={
                        'name': queue_entry['name'],
                        'is_active': True,
                        'last_token_seq': max_seq,
                    },
                )
                if queue_created:
                    created_queues += 1

                creator = users_by_username.get('nurse_csn001')
                for token_entry in queue_entry['tokens']:
                    is_called = token_entry['status'] == OpdToken.Status.CALLED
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
                    'Maharashtra demo staff created with local development fallback password.'
                )
            )

        self.stdout.write(
            self.style.SUCCESS(
                f'Additive Maharashtra seed complete: created {created_hospitals} hospitals, '
                f'{created_wards} wards, {created_beds} beds, {created_users} staff users, '
                f'{created_queues} OPD queues, {created_tokens} OPD tokens '
                f'(skipped conflicts: {skipped_conflicts}).'
            )
        )
