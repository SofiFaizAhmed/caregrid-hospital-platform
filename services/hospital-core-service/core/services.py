from datetime import timedelta, timezone as dt_timezone

from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone

from .models import Admission, Bed, Hospital, OpdToken, Ward
from .permissions import BED_MANAGEMENT_ROLES

HOLD_TTL = timedelta(minutes=15)
PUBLIC_TOKEN_NOTICE = (
    'Your position may change if other patients need urgent care. '
    'Please listen for your token and speak to the reception desk if you need help.'
)


class BedServiceError(Exception):
    """Base domain error for bed-holding and admission workflows."""


class BadRequestError(BedServiceError):
    pass


class BedNotFoundError(BedServiceError):
    pass


class BedPermissionError(BedServiceError):
    pass


class BedConflictError(BedServiceError):
    pass


class OpdServiceError(Exception):
    """Base domain error for OPD queue and token workflows."""


class TokenNotFoundError(OpdServiceError):
    pass


def format_utc_iso(dt):
    """Format an aware datetime as a UTC ISO-8601 string ending in 'Z'."""
    if dt is None:
        return None
    return (
        dt.astimezone(dt_timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace('+00:00', 'Z')
    )


def compute_hospital_status(icu_available: int, icu_total: int) -> str:
    """Compute hospital load status from ICU occupancy using shared thresholds.

    - DIVERSION: no ICU beds available (or 0 total) or >85% occupied
    - HIGH_LOAD: 75% to 85% occupied (inclusive)
    - NORMAL:    <75% occupied
    """
    if icu_total <= 0 or icu_available <= 0:
        return 'DIVERSION'

    icu_occupied = icu_total - icu_available
    # Integer cross-multiplication avoids floating-point rounding drift at 75% / 85%.
    if icu_occupied * 100 > icu_total * 85:
        return 'DIVERSION'
    if icu_occupied * 100 >= icu_total * 75:
        return 'HIGH_LOAD'
    return 'NORMAL'


def get_city_availability_payload() -> dict:
    """Fetch active hospitals with ICU/HDU/General bed totals in a single SQL query."""
    bed_counts = Hospital.objects.filter(is_active=True).annotate(
        icu_available=Count(
            'wards__beds',
            filter=Q(
                wards__ward_type=Ward.WardType.ICU,
                wards__beds__status=Bed.BedStatus.AVAILABLE,
            ),
        ),
        icu_total=Count(
            'wards__beds',
            filter=Q(wards__ward_type=Ward.WardType.ICU),
        ),
        hdu_available=Count(
            'wards__beds',
            filter=Q(
                wards__ward_type=Ward.WardType.HDU,
                wards__beds__status=Bed.BedStatus.AVAILABLE,
            ),
        ),
        hdu_total=Count(
            'wards__beds',
            filter=Q(wards__ward_type=Ward.WardType.HDU),
        ),
        general_available=Count(
            'wards__beds',
            filter=Q(
                wards__ward_type=Ward.WardType.GENERAL,
                wards__beds__status=Bed.BedStatus.AVAILABLE,
            ),
        ),
        general_total=Count(
            'wards__beds',
            filter=Q(wards__ward_type=Ward.WardType.GENERAL),
        ),
    ).order_by('distance_km', 'name').values(
        'code',
        'name',
        'area',
        'distance_km',
        'emergency_phone',
        'avg_opd_wait_mins',
        'icu_available',
        'icu_total',
        'hdu_available',
        'hdu_total',
        'general_available',
        'general_total',
    )

    hospitals = [
        {
            'id': row['code'],
            'name': row['name'],
            'area': row['area'],
            'distanceKm': float(row['distance_km']),
            'emergencyPhone': row['emergency_phone'],
            'beds': {
                'icu': {
                    'available': row['icu_available'],
                    'total': row['icu_total'],
                },
                'hdu': {
                    'available': row['hdu_available'],
                    'total': row['hdu_total'],
                },
                'general': {
                    'available': row['general_available'],
                    'total': row['general_total'],
                },
            },
            'avgOpdWaitMins': row['avg_opd_wait_mins'],
            'status': compute_hospital_status(row['icu_available'], row['icu_total']),
        }
        for row in bed_counts
    ]

    updated_at = format_utc_iso(timezone.now())

    return {
        'updatedAt': updated_at,
        'hospitals': hospitals,
    }


def _assert_can_manage_beds(profile):
    if (
        profile is None
        or profile.role not in BED_MANAGEMENT_ROLES
        or profile.hospital_id is None
    ):
        raise BedPermissionError(
            'Your role is not authorized to hold beds or create admissions.'
        )


def _is_hold_expired(bed, current_time):
    return (
        bed.status == Bed.BedStatus.HELD
        and (bed.hold_expires_at is None or bed.hold_expires_at <= current_time)
    )


def hold_bed(bed_id, user, profile, now=None):
    """Atomically place a 15-minute hold on a bed using PostgreSQL FOR UPDATE."""
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()

    with transaction.atomic():
        try:
            # of=('self',) locks only this core_bed row, never parent ward/hospital rows.
            bed = (
                Bed.objects.select_for_update(of=('self',))
                .select_related('ward', 'ward__hospital')
                .get(id=bed_id)
            )
        except Bed.DoesNotExist as exc:
            raise BedNotFoundError('Bed not found.') from exc

        # Enforce hospital scope before checking status so 403 always beats 409.
        if bed.ward.hospital_id != profile.hospital_id:
            raise BedPermissionError(
                'You do not have permission to hold a bed at another hospital.'
            )

        if bed.status != Bed.BedStatus.AVAILABLE and not _is_hold_expired(bed, current_time):
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be held.'
            )

        bed.status = Bed.BedStatus.HELD
        bed.held_by = user
        bed.hold_expires_at = current_time + HOLD_TTL
        bed.version += 1
        bed.save(
            update_fields=[
                'status',
                'held_by',
                'hold_expires_at',
                'version',
                'updated_at',
            ]
        )
        return bed


def _fetch_existing_admission(idempotency_key, profile):
    existing = (
        Admission.objects.select_related('hospital', 'bed', 'admitted_by')
        .filter(idempotency_key=idempotency_key)
        .first()
    )
    if existing is None:
        return None
    if existing.hospital_id != profile.hospital_id:
        raise BedPermissionError(
            'This Idempotency-Key belongs to another hospital.'
        )
    return existing


def admit_patient(bed_id, patient_reference, idempotency_key, user, profile, now=None):
    """Idempotently admit a patient onto an available, own-held, or expired-hold bed.

    Returns (admission, created). created=False indicates an idempotent replay.
    """
    _assert_can_manage_beds(profile)

    cleaned_key = (idempotency_key or '').strip()
    if not cleaned_key:
        raise BadRequestError('Idempotency-Key header is required.')

    cleaned_ref = (patient_reference or '').strip()
    if not cleaned_ref:
        raise BadRequestError('patientReference is required.')

    current_time = now or timezone.now()

    with transaction.atomic():
        existing = _fetch_existing_admission(cleaned_key, profile)
        if existing is not None:
            return existing, False

        try:
            bed = (
                Bed.objects.select_for_update(of=('self',))
                .select_related('ward', 'ward__hospital')
                .get(id=bed_id)
            )
        except Bed.DoesNotExist as exc:
            raise BedNotFoundError('Bed not found.') from exc

        if bed.ward.hospital_id != profile.hospital_id:
            raise BedPermissionError(
                'You do not have permission to admit a patient at another hospital.'
            )

        is_available = bed.status == Bed.BedStatus.AVAILABLE
        is_held_by_caller = (
            bed.status == Bed.BedStatus.HELD and bed.held_by_id == user.id
        )
        is_expired = _is_hold_expired(bed, current_time)

        if not (is_available or is_held_by_caller or is_expired):
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be admitted.'
            )

        try:
            # Savepoint protects against simultaneous requests racing with the same key.
            with transaction.atomic():
                admission = Admission.objects.create(
                    hospital=bed.ward.hospital,
                    bed=bed,
                    admitted_by=user,
                    patient_reference=cleaned_ref,
                    status=Admission.Status.ACTIVE,
                    idempotency_key=cleaned_key,
                )
        except IntegrityError:
            existing = _fetch_existing_admission(cleaned_key, profile)
            if existing is not None:
                return existing, False
            raise

        bed.status = Bed.BedStatus.OCCUPIED
        bed.held_by = None
        bed.hold_expires_at = None
        bed.version += 1
        bed.save(
            update_fields=[
                'status',
                'held_by',
                'hold_expires_at',
                'version',
                'updated_at',
            ]
        )
        # Keep related objects attached for response serialization without extra queries.
        admission.hospital = bed.ward.hospital
        admission.bed = bed
        admission.admitted_by = user
        return admission, True


def get_public_token_status(tracking_code: str) -> dict:
    """Return zero-PII live queue position for a token looked up only by tracking code."""
    normalized = (tracking_code or '').strip().upper()
    if not normalized:
        raise TokenNotFoundError('Token not found.')

    try:
        token = (
            OpdToken.objects.select_related('queue', 'queue__hospital')
            .get(tracking_code=normalized)
        )
    except OpdToken.DoesNotExist as exc:
        raise TokenNotFoundError('Token not found.') from exc

    if token.status == OpdToken.Status.WAITING:
        strictly_ahead_waiting = (
            Q(priority__gt=token.priority)
            | Q(priority=token.priority, created_at__lt=token.created_at)
            | Q(
                priority=token.priority,
                created_at=token.created_at,
                sequence_number__lt=token.sequence_number,
            )
            | Q(
                priority=token.priority,
                created_at=token.created_at,
                sequence_number=token.sequence_number,
                id__lt=token.id,
            )
        )
        patients_ahead = OpdToken.objects.filter(
            queue_id=token.queue_id,
            service_date=token.service_date,
        ).filter(
            Q(status__in=(OpdToken.Status.CALLED, OpdToken.Status.IN_CONSULTATION))
            | (Q(status=OpdToken.Status.WAITING) & strictly_ahead_waiting)
        ).count()
    elif token.status in (OpdToken.Status.CALLED, OpdToken.Status.IN_CONSULTATION):
        patients_ahead = 0
    else:
        patients_ahead = None

    return {
        'trackingCode': token.tracking_code,
        'displayNumber': token.display_number,
        'hospitalCode': token.queue.hospital.code,
        'hospitalName': token.queue.hospital.name,
        'queueCode': token.queue.code,
        'department': token.queue.name,
        'status': token.status,
        'priority': OpdToken.Priority(token.priority).name,
        'patientsAhead': patients_ahead,
        'notice': PUBLIC_TOKEN_NOTICE,
        'updatedAt': format_utc_iso(token.updated_at),
    }
