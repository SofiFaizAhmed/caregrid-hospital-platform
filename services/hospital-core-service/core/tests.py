from decimal import Decimal

from django.core.management import call_command
from django.db import IntegrityError, transaction
from django.test import TestCase

from core.models import Bed, Hospital, Ward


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
