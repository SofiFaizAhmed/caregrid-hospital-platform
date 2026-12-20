from datetime import date, timedelta, timezone as dt_timezone

from django.db import IntegrityError, transaction
from django.db.models import Count, OuterRef, Q, Subquery
from django.utils import timezone

from .models import Admission, Bed, Hospital, OpdQueue, OpdToken, StaffProfile, Ward
from .permissions import (
    BED_MANAGEMENT_ROLES,
    BED_READY_ROLES,
    CLINICAL_CONSULTATION_ROLES,
    QUEUE_MANAGEMENT_ROLES,
)

HOLD_TTL = timedelta(minutes=15)
PUBLIC_TOKEN_NOTICE = (
    'Your position may change if other patients need urgent care. '
    'Please listen for your token and speak to the reception desk if you need help.'
)

PRIORITY_NAME_TO_VALUE = {
    choice.name: choice.value for choice in OpdToken.Priority
}

ALLOWED_TOKEN_TRANSITIONS = {
    OpdToken.Status.WAITING: frozenset({
        OpdToken.Status.CALLED,
        OpdToken.Status.CANCELLED,
    }),
    OpdToken.Status.CALLED: frozenset({
        OpdToken.Status.IN_CONSULTATION,
        OpdToken.Status.TEMPORARILY_UNAVAILABLE,
        OpdToken.Status.WAITING,
        OpdToken.Status.CANCELLED,
    }),
    OpdToken.Status.TEMPORARILY_UNAVAILABLE: frozenset({
        OpdToken.Status.WAITING,
        OpdToken.Status.CALLED,
        OpdToken.Status.CANCELLED,
    }),
    OpdToken.Status.IN_CONSULTATION: frozenset({
        OpdToken.Status.COMPLETED,
    }),
    OpdToken.Status.COMPLETED: frozenset(),
    OpdToken.Status.CANCELLED: frozenset(),
}

CONSULTATION_STATUSES = frozenset({
    OpdToken.Status.IN_CONSULTATION,
    OpdToken.Status.COMPLETED,
})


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


class QueueNotFoundError(OpdServiceError):
    pass


class QueueConflictError(OpdServiceError):
    pass


class QueuePermissionError(OpdServiceError):
    pass


class QueueValidationError(OpdServiceError):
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


def _assert_can_mark_bed_ready(profile):
    if (
        profile is None
        or profile.role not in BED_READY_ROLES
        or profile.hospital_id is None
    ):
        raise BedPermissionError(
            'Only a triage nurse or hospital administrator can mark a bed ready.'
        )


def release_bed_hold(bed_id, user, profile, now=None):
    """Release a HELD bed back to AVAILABLE.

    Active holds can only be released by the hold owner or HOSPITAL_ADMIN.
    Expired holds can be released by any bed-managing role in the same hospital.
    """
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()

    with transaction.atomic():
        try:
            bed = (
                Bed.objects.select_for_update(of=('self',))
                .select_related('ward', 'ward__hospital')
                .get(id=bed_id)
            )
        except Bed.DoesNotExist as exc:
            raise BedNotFoundError('Bed not found.') from exc

        # Enforce hospital scope before inspecting bed status so 403 always beats 409.
        if bed.ward.hospital_id != profile.hospital_id:
            raise BedPermissionError(
                'You do not have permission to release a bed hold at another hospital.'
            )

        if bed.status != Bed.BedStatus.HELD:
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and has no hold to release.'
            )

        is_expired = _is_hold_expired(bed, current_time)
        is_owner = bed.held_by_id == user.id
        is_hospital_admin = profile.role == StaffProfile.Role.HOSPITAL_ADMIN

        if not is_expired and not is_owner and not is_hospital_admin:
            raise BedPermissionError(
                'Only the hold owner or a hospital administrator can release an active hold.'
            )

        bed.status = Bed.BedStatus.AVAILABLE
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
        return bed


def discharge_bed(bed_id, user, profile, now=None):
    """Transition an OCCUPIED bed to CLEANING and close any active Admission rows.

    Locks Bed first, then Admission, to keep lock ordering consistent.
    """
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()

    with transaction.atomic():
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
                'You do not have permission to discharge a bed at another hospital.'
            )

        if bed.status != Bed.BedStatus.OCCUPIED:
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be discharged.'
            )

        active_admissions = list(
            Admission.objects.select_for_update(of=('self',)).filter(
                bed_id=bed.id,
                status=Admission.Status.ACTIVE,
            )
        )
        discharged_ids = [str(admission.id) for admission in active_admissions]
        if active_admissions:
            Admission.objects.filter(
                id__in=[admission.id for admission in active_admissions]
            ).update(
                status=Admission.Status.DISCHARGED,
                discharged_at=current_time,
                discharged_by=user,
            )

        bed.status = Bed.BedStatus.CLEANING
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
        return bed, discharged_ids


def mark_bed_ready(
    bed_id,
    *,
    cleaning_confirmed,
    staff_and_equipment_ready,
    user,
    profile,
):
    """Transition a CLEANING bed back to AVAILABLE after explicit staff attestation."""
    _assert_can_mark_bed_ready(profile)

    with transaction.atomic():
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
                'You do not have permission to mark a bed ready at another hospital.'
            )

        if cleaning_confirmed is not True or staff_and_equipment_ready is not True:
            raise BadRequestError(
                'Both cleaningConfirmed and staffAndEquipmentReady must be true.'
            )

        if bed.status != Bed.BedStatus.CLEANING:
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be marked ready before CLEANING.'
            )

        bed.status = Bed.BedStatus.AVAILABLE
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
        return bed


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


def _assert_can_manage_queue(profile):
    if (
        profile is None
        or profile.role not in QUEUE_MANAGEMENT_ROLES
        or profile.hospital_id is None
    ):
        raise QueuePermissionError(
            'Your role is not authorized to manage OPD queues.'
        )


def _lock_queue_for_staff(queue_id, profile):
    """Lock the parent OpdQueue row first to enforce consistent lock ordering."""
    try:
        queue = (
            OpdQueue.objects.select_for_update(of=('self',))
            .select_related('hospital')
            .get(id=queue_id)
        )
    except OpdQueue.DoesNotExist as exc:
        raise QueueNotFoundError('OPD queue not found.') from exc

    if queue.hospital_id != profile.hospital_id:
        raise QueuePermissionError(
            'You do not have permission to access an OPD queue at another hospital.'
        )
    return queue


def _parse_priority(raw_priority):
    normalized = str(raw_priority or '').strip().upper()
    if normalized not in PRIORITY_NAME_TO_VALUE:
        raise QueueValidationError(
            'priority must be one of NORMAL, URGENT, or EMERGENCY.'
        )
    return PRIORITY_NAME_TO_VALUE[normalized]


def _serialize_staff_token(token):
    return {
        'id': str(token.id),
        'trackingCode': token.tracking_code,
        'displayNumber': token.display_number,
        'patientReference': token.patient_reference,
        'priority': OpdToken.Priority(token.priority).name,
        'status': token.status,
        'missedCallCount': token.missed_call_count,
        'serviceDate': token.service_date.isoformat(),
        'createdAt': format_utc_iso(token.created_at),
        'calledAt': format_utc_iso(token.called_at),
        'completedAt': format_utc_iso(token.completed_at),
        'updatedAt': format_utc_iso(token.updated_at),
    }


def list_hospital_opd_queues(hospital_code):
    """List a hospital's OPD queues with live today counts in constant SQL queries."""
    hospital = Hospital.objects.filter(code=hospital_code, is_active=True).first()
    if hospital is None:
        raise QueueNotFoundError('Active hospital not found.')

    today = timezone.localdate()
    current_called_subquery = (
        OpdToken.objects.filter(
            queue_id=OuterRef('pk'),
            service_date=today,
            status=OpdToken.Status.CALLED,
        )
        .order_by('-called_at', '-updated_at')
        .values('display_number')[:1]
    )

    queues = (
        OpdQueue.objects.filter(hospital=hospital)
        .annotate(
            waiting_count=Count(
                'tokens',
                filter=Q(
                    tokens__service_date=today,
                    tokens__status=OpdToken.Status.WAITING,
                ),
            ),
            called_count=Count(
                'tokens',
                filter=Q(
                    tokens__service_date=today,
                    tokens__status=OpdToken.Status.CALLED,
                ),
            ),
            in_consultation_count=Count(
                'tokens',
                filter=Q(
                    tokens__service_date=today,
                    tokens__status=OpdToken.Status.IN_CONSULTATION,
                ),
            ),
            temporarily_unavailable_count=Count(
                'tokens',
                filter=Q(
                    tokens__service_date=today,
                    tokens__status=OpdToken.Status.TEMPORARILY_UNAVAILABLE,
                ),
            ),
            current_called_display_number=Subquery(current_called_subquery),
        )
        .order_by('code')
    )

    return {
        'hospitalCode': hospital.code,
        'serviceDate': today.isoformat(),
        'queues': [
            {
                'id': str(queue.id),
                'code': queue.code,
                'name': queue.name,
                'isActive': queue.is_active,
                'waitingCount': queue.waiting_count,
                'calledCount': queue.called_count,
                'inConsultationCount': queue.in_consultation_count,
                'temporarilyUnavailableCount': queue.temporarily_unavailable_count,
                'currentCalledDisplayNumber': queue.current_called_display_number,
            }
            for queue in queues
        ],
    }


def create_opd_queue(hospital_code, *, code, name, profile):
    """Create a new OPD queue for a hospital (HOSPITAL_ADMIN of that hospital only)."""
    _assert_can_manage_queue(profile)
    if (
        profile.role != StaffProfile.Role.HOSPITAL_ADMIN
        or profile.hospital.code != hospital_code
    ):
        raise QueuePermissionError(
            'Only a hospital administrator for this hospital can create OPD queues.'
        )

    cleaned_code = str(code or '').strip().upper()
    cleaned_name = str(name or '').strip()
    if not cleaned_code:
        raise QueueValidationError('code is required.')
    if len(cleaned_code) > 32:
        raise QueueValidationError('code must be 32 characters or fewer.')
    if not cleaned_name:
        raise QueueValidationError('name is required.')
    if len(cleaned_name) > 120:
        raise QueueValidationError('name must be 120 characters or fewer.')

    hospital = Hospital.objects.filter(code=hospital_code, is_active=True).first()
    if hospital is None:
        raise QueueNotFoundError('Active hospital not found.')

    try:
        queue = OpdQueue.objects.create(
            hospital=hospital,
            code=cleaned_code,
            name=cleaned_name,
        )
    except IntegrityError as exc:
        raise QueueConflictError(
            f'An OPD queue with code {cleaned_code} already exists for this hospital.'
        ) from exc

    return {
        'id': str(queue.id),
        'code': queue.code,
        'name': queue.name,
        'isActive': queue.is_active,
        'waitingCount': 0,
        'calledCount': 0,
        'inConsultationCount': 0,
        'temporarilyUnavailableCount': 0,
        'currentCalledDisplayNumber': None,
    }


def list_queue_tokens(queue_id, *, profile, service_date=None):
    """List a queue's tokens for a given service date in deterministic priority order."""
    _assert_can_manage_queue(profile)

    queue = OpdQueue.objects.select_related('hospital').filter(id=queue_id).first()
    if queue is None:
        raise QueueNotFoundError('OPD queue not found.')
    if queue.hospital_id != profile.hospital_id:
        raise QueuePermissionError(
            'You do not have permission to view tokens for another hospital.'
        )

    if service_date is None or service_date == '':
        target_date = timezone.localdate()
    elif isinstance(service_date, date):
        target_date = service_date
    else:
        try:
            target_date = date.fromisoformat(str(service_date).strip())
        except ValueError as exc:
            raise QueueValidationError('serviceDate must use YYYY-MM-DD format.') from exc

    tokens = (
        OpdToken.objects.filter(queue=queue, service_date=target_date)
        .order_by('-priority', 'created_at', 'sequence_number', 'id')
    )

    return {
        'queueId': str(queue.id),
        'queueCode': queue.code,
        'queueName': queue.name,
        'hospitalCode': queue.hospital.code,
        'serviceDate': target_date.isoformat(),
        'tokens': [_serialize_staff_token(token) for token in tokens],
    }


def issue_opd_token(queue_id, *, patient_reference, priority, user, profile):
    """Atomically increment queue sequence and issue a new OPD token."""
    _assert_can_manage_queue(profile)

    cleaned_ref = str(patient_reference or '').strip()
    if not cleaned_ref:
        raise QueueValidationError('patientReference is required.')
    if len(cleaned_ref) > 64:
        raise QueueValidationError('patientReference must be 64 characters or fewer.')

    priority_value = _parse_priority(priority if priority is not None else 'NORMAL')
    service_date = timezone.localdate()

    with transaction.atomic():
        queue = _lock_queue_for_staff(queue_id, profile)
        if not queue.is_active:
            raise QueueConflictError(
                'This OPD queue is inactive and cannot issue new tokens.'
            )

        queue.last_token_seq += 1
        queue.save(update_fields=['last_token_seq', 'updated_at'])

        prefix = queue.code.split('-')[0].upper()
        display_number = f'{prefix}-{queue.last_token_seq:03d}'

        token = OpdToken.objects.create(
            queue=queue,
            service_date=service_date,
            sequence_number=queue.last_token_seq,
            display_number=display_number,
            patient_reference=cleaned_ref,
            priority=priority_value,
            status=OpdToken.Status.WAITING,
            created_by=user,
            updated_by=user,
        )
        return _serialize_staff_token(token)


def call_next_opd_token(queue_id, *, user, profile, now=None):
    """Atomically call the highest-priority WAITING token for today."""
    _assert_can_manage_queue(profile)
    current_time = now or timezone.now()
    today = timezone.localdate()

    with transaction.atomic():
        queue = _lock_queue_for_staff(queue_id, profile)
        if not queue.is_active:
            raise QueueConflictError('This OPD queue is inactive.')

        token = (
            OpdToken.objects.select_for_update(of=('self',))
            .filter(
                queue=queue,
                service_date=today,
                status=OpdToken.Status.WAITING,
            )
            .order_by('-priority', 'created_at', 'sequence_number', 'id')
            .first()
        )
        if token is None:
            raise QueueConflictError('No waiting tokens in this queue.')

        token.status = OpdToken.Status.CALLED
        token.called_at = current_time
        token.updated_by = user
        token.save(update_fields=['status', 'called_at', 'updated_by', 'updated_at'])
        return _serialize_staff_token(token)


def update_opd_token(token_id, *, status=None, priority=None, user, profile, now=None):
    """Atomically update token status and/or priority using strict parent-first locking."""
    _assert_can_manage_queue(profile)

    if status is None and priority is None:
        raise QueueValidationError('Provide at least one of status or priority.')

    next_status = None
    if status is not None:
        normalized_status = str(status).strip().upper()
        if normalized_status not in OpdToken.Status.values:
            raise QueueValidationError('Invalid token status.')
        next_status = normalized_status

    next_priority = _parse_priority(priority) if priority is not None else None
    current_time = now or timezone.now()

    queue_id = (
        OpdToken.objects.filter(id=token_id)
        .values_list('queue_id', flat=True)
        .first()
    )
    if queue_id is None:
        raise QueueNotFoundError('OPD token not found.')

    with transaction.atomic():
        # Always lock parent OpdQueue before child OpdToken to prevent deadlocks.
        queue = _lock_queue_for_staff(queue_id, profile)
        try:
            token = OpdToken.objects.select_for_update(of=('self',)).get(
                id=token_id,
                queue_id=queue.id,
            )
        except OpdToken.DoesNotExist as exc:
            raise QueueNotFoundError('OPD token not found.') from exc

        if (
            next_status in CONSULTATION_STATUSES
            and profile.role not in CLINICAL_CONSULTATION_ROLES
        ):
            raise QueuePermissionError(
                'Only a doctor or hospital administrator can start or complete consultations.'
            )

        update_fields = ['updated_by', 'updated_at']

        if next_priority is not None:
            if token.status != OpdToken.Status.WAITING:
                raise QueueConflictError(
                    'Priority can only be changed while a token is WAITING.'
                )
            token.priority = next_priority
            update_fields.append('priority')

        if next_status is not None and next_status != token.status:
            allowed = ALLOWED_TOKEN_TRANSITIONS.get(token.status, frozenset())
            if next_status not in allowed:
                raise QueueConflictError(
                    f'Cannot transition token from {token.status} to {next_status}.'
                )

            token.status = next_status
            update_fields.append('status')

            if next_status == OpdToken.Status.TEMPORARILY_UNAVAILABLE:
                token.missed_call_count += 1
                update_fields.append('missed_call_count')
            elif next_status == OpdToken.Status.CALLED:
                token.called_at = current_time
                update_fields.append('called_at')
            elif next_status == OpdToken.Status.COMPLETED:
                token.completed_at = current_time
                update_fields.append('completed_at')

        token.updated_by = user
        token.save(update_fields=update_fields)
        return _serialize_staff_token(token)
