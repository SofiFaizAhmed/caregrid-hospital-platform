import uuid

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q


class Hospital(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=200)
    area = models.CharField(max_length=120)
    city = models.CharField(max_length=120, default='New Delhi')
    distance_km = models.DecimalField(max_digits=6, decimal_places=2)
    latitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True
    )
    longitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True
    )
    emergency_phone = models.CharField(max_length=32)
    avg_opd_wait_mins = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['distance_km', 'name']

    def __str__(self):
        return f'{self.name} ({self.code})'


class Ward(models.Model):
    class WardType(models.TextChoices):
        ICU = 'ICU', 'ICU'
        HDU = 'HDU', 'HDU'
        GENERAL = 'GENERAL', 'General'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hospital = models.ForeignKey(
        Hospital,
        on_delete=models.CASCADE,
        related_name='wards',
    )
    name = models.CharField(max_length=120)
    ward_type = models.CharField(max_length=16, choices=WardType.choices)

    class Meta:
        ordering = ['hospital', 'ward_type', 'name']
        constraints = [
            models.UniqueConstraint(
                fields=['hospital', 'name'],
                name='uniq_ward_hospital_name',
            ),
        ]

    def __str__(self):
        return f'{self.hospital.name} - {self.name}'


class Bed(models.Model):
    class BedStatus(models.TextChoices):
        AVAILABLE = 'AVAILABLE', 'Available'
        HELD = 'HELD', 'Held'
        OCCUPIED = 'OCCUPIED', 'Occupied'
        CLEANING = 'CLEANING', 'Cleaning'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    ward = models.ForeignKey(
        Ward,
        on_delete=models.CASCADE,
        related_name='beds',
    )
    bed_number = models.CharField(max_length=32)
    status = models.CharField(
        max_length=16,
        choices=BedStatus.choices,
        default=BedStatus.AVAILABLE,
    )
    held_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='held_beds',
    )
    hold_expires_at = models.DateTimeField(null=True, blank=True)
    version = models.PositiveIntegerField(default=1)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['ward', 'bed_number']
        constraints = [
            models.UniqueConstraint(
                fields=['ward', 'bed_number'],
                name='uniq_bed_ward_number',
            ),
        ]
        indexes = [
            models.Index(
                fields=['ward', 'status'],
                name='idx_bed_ward_status',
            ),
        ]

    def __str__(self):
        return f'{self.ward.name} - {self.bed_number} ({self.status})'


class StaffProfile(models.Model):
    class Role(models.TextChoices):
        CITY_AUTHORITY = 'CITY_AUTHORITY', 'City Authority'
        HOSPITAL_ADMIN = 'HOSPITAL_ADMIN', 'Hospital Admin'
        TRIAGE_NURSE = 'TRIAGE_NURSE', 'Triage Nurse'
        DOCTOR = 'DOCTOR', 'Doctor'
        PHARMACY_MANAGER = 'PHARMACY_MANAGER', 'Pharmacy Manager'

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='staff_profile',
    )
    role = models.CharField(max_length=32, choices=Role.choices)
    hospital = models.ForeignKey(
        Hospital,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='staff_profiles',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['user__username']
        constraints = [
            models.CheckConstraint(
                condition=Q(role='CITY_AUTHORITY') | Q(hospital__isnull=False),
                name='chk_staff_hospital_required_for_scoped_roles',
            ),
        ]

    def clean(self):
        super().clean()
        if self.role != self.Role.CITY_AUTHORITY and self.hospital_id is None:
            raise ValidationError(
                {'hospital': 'A hospital must be assigned for hospital-scoped staff roles.'}
            )

    def __str__(self):
        scope = self.hospital.code if self.hospital_id else 'CITY_WIDE'
        return f'{self.user.username} ({self.role} - {scope})'


class Admission(models.Model):
    class Status(models.TextChoices):
        ACTIVE = 'ACTIVE', 'Active'
        DISCHARGED = 'DISCHARGED', 'Discharged'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hospital = models.ForeignKey(
        Hospital,
        on_delete=models.PROTECT,
        related_name='admissions',
    )
    bed = models.ForeignKey(
        Bed,
        on_delete=models.PROTECT,
        related_name='admissions',
    )
    admitted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='created_admissions',
    )
    patient_reference = models.CharField(max_length=64)
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.ACTIVE,
    )
    idempotency_key = models.CharField(max_length=128, unique=True)
    admitted_at = models.DateTimeField(auto_now_add=True)
    discharged_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-admitted_at']
        indexes = [
            models.Index(
                fields=['hospital', 'status'],
                name='idx_admission_hosp_status',
            ),
        ]

    def __str__(self):
        return f'{self.patient_reference} - {self.bed.bed_number} ({self.status})'
