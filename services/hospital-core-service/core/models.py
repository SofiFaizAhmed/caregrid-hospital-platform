import secrets
import uuid

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q
from django.utils import timezone

TRACKING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'


def generate_tracking_code() -> str:
    """Generate an unambiguous CSPRNG tracking code formatted as CG-XXXX-XXXX."""
    part1 = ''.join(secrets.choice(TRACKING_CODE_ALPHABET) for _ in range(4))
    part2 = ''.join(secrets.choice(TRACKING_CODE_ALPHABET) for _ in range(4))
    return f'CG-{part1}-{part2}'


class Hospital(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=200)
    area = models.CharField(max_length=120)
    city = models.CharField(max_length=120, default='New Delhi')
    city_id = models.CharField(max_length=64, blank=True, default='', db_index=True)
    distance_km = models.DecimalField(max_digits=6, decimal_places=2)
    latitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True
    )
    longitude = models.DecimalField(
        max_digits=9, decimal_places=6, null=True, blank=True
    )
    emergency_phone = models.CharField(max_length=32)
    avg_opd_wait_mins = models.PositiveIntegerField(default=0)
    # Only set for facilities created by the isolated portfolio launcher.
    practice_opd_desks = models.PositiveSmallIntegerField(null=True, blank=True)
    practice_vehicles = models.PositiveSmallIntegerField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    public_status_paused = models.BooleanField(default=False)
    public_pause_reason = models.CharField(max_length=160, blank=True, default='')
    public_paused_at = models.DateTimeField(null=True, blank=True)
    public_paused_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='paused_hospitals',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['distance_km', 'name']

    def save(self, *args, **kwargs):
        if self._state.adding and not self.city_id and self.city:
            from .cities import infer_city_id_silent

            self.city_id = infer_city_id_silent(self.city)
        return super().save(*args, **kwargs)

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
        PENDING_CHECK = 'PENDING_CHECK', 'Pending Readiness Check'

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


class BedAdditionBatch(models.Model):
    """Tracks idempotent bulk bed-addition requests per hospital."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hospital = models.ForeignKey(
        Hospital,
        on_delete=models.PROTECT,
        related_name='bed_addition_batches',
    )
    ward = models.ForeignKey(
        Ward,
        on_delete=models.PROTECT,
        related_name='bed_addition_batches',
    )
    idempotency_key = models.CharField(max_length=128)
    quantity = models.PositiveIntegerField()
    bed_numbers = models.JSONField(default=list)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='bed_addition_batches',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        constraints = [
            models.UniqueConstraint(
                fields=['hospital', 'idempotency_key'],
                name='uniq_bed_addition_idempotency_per_hospital',
            ),
        ]

    def __str__(self):
        return f'{self.hospital.code} - {self.ward.name} (+{self.quantity})'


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
    # Explicitly assigned capacity managers only. Legacy observers have no write scope.
    managed_city_id = models.CharField(max_length=64, blank=True, default='')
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


class PublicUserProfile(models.Model):
    """Non-staff public account profile storing only non-sensitive preferences."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='public_profile',
    )
    saved_city = models.CharField(max_length=120)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['user__username']

    def __str__(self):
        return f'{self.user.username} (PUBLIC_USER - {self.saved_city})'


class PracticeTrip(models.Model):
    """A local exercise only. No pickup location, contact or patient details."""
    class State(models.TextChoices):
        REQUESTED = 'REQUESTED'
        ASSIGNED = 'ASSIGNED'
        EN_ROUTE = 'EN_ROUTE'
        COMPLETED = 'COMPLETED'
        CANCELLED = 'CANCELLED'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    visitor = models.ForeignKey(PublicUserProfile, on_delete=models.CASCADE)
    hospital = models.ForeignKey(Hospital, on_delete=models.CASCADE)
    state = models.CharField(max_length=12, choices=State.choices, default=State.REQUESTED)
    unit = models.PositiveSmallIntegerField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['visitor'], condition=Q(state__in=['REQUESTED', 'ASSIGNED', 'EN_ROUTE']),
                name='one_active_practice_trip_per_visitor',
            ),
            models.UniqueConstraint(
                fields=['hospital', 'unit'], condition=Q(state__in=['ASSIGNED', 'EN_ROUTE']),
                name='one_active_practice_trip_per_unit',
            ),
        ]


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
    discharged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='discharged_admissions',
    )

    class Meta:
        ordering = ['-admitted_at']
        constraints = [
            models.UniqueConstraint(
                fields=['bed'],
                condition=Q(status='ACTIVE'),
                name='uniq_active_admission_per_bed',
            ),
        ]
        indexes = [
            models.Index(
                fields=['hospital', 'status'],
                name='idx_admission_hosp_status',
            ),
        ]

    def __str__(self):
        return f'{self.patient_reference} - {self.bed.bed_number} ({self.status})'


class OpdQueue(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hospital = models.ForeignKey(
        Hospital,
        on_delete=models.PROTECT,
        related_name='opd_queues',
    )
    code = models.CharField(max_length=32)
    name = models.CharField(max_length=120)
    is_active = models.BooleanField(default=True)
    last_token_seq = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['hospital', 'code']
        constraints = [
            models.UniqueConstraint(
                fields=['hospital', 'code'],
                name='uniq_opd_queue_hospital_code',
            ),
        ]

    def __str__(self):
        return f'{self.hospital.code} - {self.name} ({self.code})'


class OpdToken(models.Model):
    class Priority(models.IntegerChoices):
        NORMAL = 0, 'Normal'
        URGENT = 1, 'Urgent'
        EMERGENCY = 2, 'Emergency'

    class Status(models.TextChoices):
        WAITING = 'WAITING', 'Waiting'
        CALLED = 'CALLED', 'Called'
        TEMPORARILY_UNAVAILABLE = 'TEMPORARILY_UNAVAILABLE', 'Temporarily Unavailable'
        IN_CONSULTATION = 'IN_CONSULTATION', 'In Consultation'
        COMPLETED = 'COMPLETED', 'Completed'
        CANCELLED = 'CANCELLED', 'Cancelled'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    queue = models.ForeignKey(
        OpdQueue,
        on_delete=models.PROTECT,
        related_name='tokens',
    )
    service_date = models.DateField(default=timezone.localdate)
    sequence_number = models.PositiveIntegerField()
    display_number = models.CharField(max_length=32)
    tracking_code = models.CharField(
        max_length=24,
        unique=True,
        default=generate_tracking_code,
    )
    patient_reference = models.CharField(max_length=64)
    priority = models.IntegerField(
        choices=Priority.choices,
        default=Priority.NORMAL,
    )
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.WAITING,
    )
    missed_call_count = models.PositiveSmallIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_opd_tokens',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='updated_opd_tokens',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    called_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-priority', 'created_at', 'sequence_number', 'id']
        constraints = [
            models.UniqueConstraint(
                fields=['queue', 'service_date', 'sequence_number'],
                name='uniq_opd_token_queue_date_seq',
            ),
            models.UniqueConstraint(
                fields=['queue', 'service_date', 'display_number'],
                name='uniq_opd_token_queue_date_display',
            ),
        ]
        indexes = [
            models.Index(
                fields=[
                    'queue',
                    'service_date',
                    'status',
                    'priority',
                    'created_at',
                    'sequence_number',
                ],
                name='idx_opd_token_queue_order',
            ),
        ]

    def __str__(self):
        return f'{self.display_number} ({self.tracking_code} - {self.status})'


class AuditEventQuerySet(models.QuerySet):
    """App-layer guard blocking bulk updates/deletes on AuditEvent rows."""

    def update(self, **kwargs):
        raise ValueError('AuditEvent records are append-only and cannot be updated.')

    def delete(self):
        raise ValueError('AuditEvent records are append-only and cannot be deleted.')


class AuditEventManager(models.Manager.from_queryset(AuditEventQuerySet)):
    """Manager exposing append-only queryset guards for AuditEvent."""


class AuditEvent(models.Model):
    """Append-only operational and security audit log entry.

    Note: The save()/delete()/QuerySet guards and read-only Admin configuration
    provide application-layer protections only — they are NOT tamper-proof.
    Real-world tamper-evidence also requires restricted PostgreSQL roles
    (revoking UPDATE/DELETE/TRUNCATE) and external append-only/WORM log shipping.
    """

    class Action(models.TextChoices):
        LOGIN_SUCCESS = 'LOGIN_SUCCESS', 'Login Success'
        LOGIN_FAILED = 'LOGIN_FAILED', 'Login Failed'
        ACCESS_DENIED = 'ACCESS_DENIED', 'Access Denied'
        BED_HELD = 'BED_HELD', 'Bed Held'
        BED_HOLD_RELEASED = 'BED_HOLD_RELEASED', 'Bed Hold Released'
        PATIENT_ADMITTED = 'PATIENT_ADMITTED', 'Patient Admitted'
        BED_DISCHARGED = 'BED_DISCHARGED', 'Bed Discharged'
        BED_MARKED_READY = 'BED_MARKED_READY', 'Bed Marked Ready'
        OPD_QUEUE_CREATED = 'OPD_QUEUE_CREATED', 'OPD Queue Created'
        OPD_TOKEN_ISSUED = 'OPD_TOKEN_ISSUED', 'OPD Token Issued'
        OPD_TOKEN_CALLED = 'OPD_TOKEN_CALLED', 'OPD Token Called'
        OPD_TOKEN_UPDATED = 'OPD_TOKEN_UPDATED', 'OPD Token Updated'
        PRACTICE_TRIP_UPDATED = 'PRACTICE_TRIP_UPDATED', 'Practice Trip Updated'
        PUBLIC_PORTAL_PAUSED = 'PUBLIC_PORTAL_PAUSED', 'Public Portal Paused'
        PUBLIC_PORTAL_RESUMED = 'PUBLIC_PORTAL_RESUMED', 'Public Portal Resumed'
        ADMIN_RECORD_CHANGED = 'ADMIN_RECORD_CHANGED', 'Admin Record Changed'
        ADMIN_RECORD_DELETED = 'ADMIN_RECORD_DELETED', 'Admin Record Deleted'
        USER_SIGNED_UP = 'USER_SIGNED_UP', 'User Signed Up'
        BEDS_ADDED = 'BEDS_ADDED', 'Beds Added'
        HOSPITAL_PROFILE_UPDATED = 'HOSPITAL_PROFILE_UPDATED', 'Hospital Profile Updated'
        OPD_QUEUE_UPDATED = 'OPD_QUEUE_UPDATED', 'OPD Queue Updated'
        STAFF_INVITATION_CREATED = 'STAFF_INVITATION_CREATED', 'Staff Invitation Created'
        STAFF_INVITATION_REVOKED = 'STAFF_INVITATION_REVOKED', 'Staff Invitation Revoked'
        STAFF_INVITATION_REDEEMED = 'STAFF_INVITATION_REDEEMED', 'Staff Invitation Redeemed'

    class Outcome(models.TextChoices):
        SUCCESS = 'SUCCESS', 'Success'
        DENIED = 'DENIED', 'Denied'
        FAILED = 'FAILED', 'Failed'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    hospital = models.ForeignKey(
        Hospital,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='audit_events',
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='audit_events',
    )
    actor_username = models.CharField(max_length=150, blank=True, default='')
    actor_role = models.CharField(max_length=32, blank=True, default='ANONYMOUS')
    action = models.CharField(max_length=40, choices=Action.choices)
    outcome = models.CharField(max_length=16, choices=Outcome.choices)
    reason_code = models.CharField(max_length=64, blank=True, default='')
    target_type = models.CharField(max_length=32, blank=True, default='')
    target_id = models.CharField(max_length=64, blank=True, default='')
    request_path = models.CharField(max_length=255, blank=True, default='')
    source_ip = models.GenericIPAddressField(null=True, blank=True)
    metadata = models.JSONField(default=dict, blank=True)

    objects = AuditEventManager()

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            models.Index(
                fields=['hospital', '-created_at'],
                name='idx_audit_hospital_created',
            ),
            models.Index(
                fields=['action', '-created_at'],
                name='idx_audit_action_created',
            ),
        ]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValueError('AuditEvent records are append-only and cannot be modified.')
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError('AuditEvent records are append-only and cannot be deleted.')

    def __str__(self):
        return f'{self.action} ({self.outcome}) by {self.actor_username or "anonymous"}'


class StaffInvitation(models.Model):
    """Hospital-scoped, expiring invitation storing only a SHA-256 code digest."""

    class Role(models.TextChoices):
        TRIAGE_NURSE = StaffProfile.Role.TRIAGE_NURSE, 'Triage Nurse'
        DOCTOR = StaffProfile.Role.DOCTOR, 'Doctor'
        HOSPITAL_ADMIN = StaffProfile.Role.HOSPITAL_ADMIN, 'Hospital Admin'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    hospital = models.ForeignKey(
        Hospital,
        on_delete=models.PROTECT,
        related_name='staff_invitations',
    )
    role = models.CharField(max_length=32, choices=Role.choices)
    intended_email = models.EmailField(max_length=254)
    # Only the SHA-256 hex digest is persisted; plaintext codes are returned once.
    code_digest = models.CharField(max_length=64, unique=True)
    # Non-secret short prefix (first 8 chars) for safe admin listing and revocation.
    code_prefix = models.CharField(max_length=12)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_staff_invitations',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    used_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='redeemed_staff_invitations',
    )
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='revoked_staff_invitations',
    )
    # Only the SHA-256 hex digest of the 6-digit email verification code is stored.
    email_verification_digest = models.CharField(max_length=64, blank=True, default='')
    email_verification_expires_at = models.DateTimeField(null=True, blank=True)
    email_verification_attempts = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ['-created_at', '-id']
        constraints = [
            models.CheckConstraint(
                condition=Q(
                    role__in=[
                        'TRIAGE_NURSE',
                        'DOCTOR',
                        'HOSPITAL_ADMIN',
                    ]
                ),
                name='chk_staff_invitation_allowed_role',
            ),
        ]
        indexes = [
            models.Index(
                fields=['hospital', '-created_at'],
                name='idx_staff_inv_hosp_created',
            ),
        ]

    def __str__(self):
        return f'{self.hospital.code} - {self.role} ({self.code_prefix}...)'
