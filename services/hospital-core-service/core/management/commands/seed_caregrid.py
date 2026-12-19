import os
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.db import transaction

from core.models import Bed, Hospital, StaffProfile, Ward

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
    },
    {
        'username': 'nurse_hosp002',
        'email': 'nurse.hosp002@caregrid.local',
        'role': StaffProfile.Role.TRIAGE_NURSE,
        'hospital_code': 'hosp-002',
    },
    {
        'username': 'city_admin',
        'email': 'city.admin@caregrid.local',
        'role': StaffProfile.Role.CITY_AUTHORITY,
        'hospital_code': None,
    },
]

LOCAL_FALLBACK_DEMO_PASSWORD = 'CareGrid-Local-Dev-2026!'


class Command(BaseCommand):
    help = 'Idempotently seed CareGrid hospitals, wards, beds, and local demo staff users.'

    def handle(self, *args, **options):
        created_hospitals = 0
        created_wards = 0
        created_beds = 0
        created_users = 0
        hospitals_by_code = {}

        env_password = os.environ.get('CAREGRID_DEMO_PASSWORD', '').strip()
        demo_password = env_password or LOCAL_FALLBACK_DEMO_PASSWORD
        user_model = get_user_model()

        with transaction.atomic():
            for entry in SEED_HOSPITALS:
                hospital_defaults = {
                    'name': entry['name'],
                    'area': entry['area'],
                    'city': entry['city'],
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
                user, user_created = user_model.objects.get_or_create(
                    username=staff['username'],
                    defaults={'email': staff['email']},
                )
                if user_created or not user.has_usable_password():
                    user.set_password(demo_password)
                    user.save(update_fields=['password'])
                if user_created:
                    created_users += 1

                assigned_hospital = (
                    hospitals_by_code[staff['hospital_code']]
                    if staff['hospital_code']
                    else None
                )
                StaffProfile.objects.update_or_create(
                    user=user,
                    defaults={
                        'role': staff['role'],
                        'hospital': assigned_hospital,
                    },
                )

        if not env_password:
            self.stdout.write(
                self.style.WARNING(
                    'CAREGRID_DEMO_PASSWORD not set; newly created demo staff users '
                    f'use local dev password: {LOCAL_FALLBACK_DEMO_PASSWORD}'
                )
            )

        self.stdout.write(
            self.style.SUCCESS(
                f'Seed complete: created {created_hospitals} hospitals, '
                f'{created_wards} wards, {created_beds} beds, {created_users} staff users '
                f'(DB totals: {Hospital.objects.count()} hospitals, '
                f'{Ward.objects.count()} wards, {Bed.objects.count()} beds, '
                f'{StaffProfile.objects.count()} staff profiles).'
            )
        )
