import uuid

from django.db import models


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
