import hashlib
import hmac
import ipaddress
import logging
import math
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import date, timedelta, timezone as dt_timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import send_mail
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Func, Max, OuterRef, Q, Subquery, Value
from django.db.models.functions import Lower, Trim
from django.utils import timezone

from .cities import (
    CANONICAL_CITIES_BY_ID,
    CityAmbiguousError,
    infer_city_id_silent,
    normalize_alias_key,
    normalize_city_name,
    resolve_city_for_storage,
    resolve_city_query,
    serialize_canonical_city,
    slugify_city_id,
)

from .models import (
    Admission,
    AuditEvent,
    Bed,
    BedAdditionBatch,
    Hospital,
    OpdQueue,
    OpdToken,
    PublicUserProfile,
    StaffInvitation,
    StaffProfile,
    Ward,
)
from .reporting import notify_after_commit, reports_for
from .portfolio import active_sites, practice_enabled, site_allowed
from .permissions import (
    can_allocate_beds,
    BED_MANAGEMENT_ROLES,
    BED_READY_ROLES,
    CLINICAL_CONSULTATION_ROLES,
    PUBLIC_VISIBILITY_ROLES,
    QUEUE_MANAGEMENT_ROLES,
)

DEFAULT_PUBLIC_PAUSE_NOTICE = (
    'Availability temporarily paused — please contact the hospital directly to confirm.'
)

logger = logging.getLogger(__name__)

HOLD_TTL = timedelta(minutes=15)
PUBLIC_TOKEN_NOTICE = (
    'Your position may change if other patients need urgent care. '
    'Please listen for your token and speak to the reception desk if you need help.'
)

AUDIT_METADATA_ALLOWLIST = frozenset({
    'bedNumber',
    'wardType',
    'wardId',
    'wardName',
    'quantity',
    'bedNumbers',
    'bedStatus',
    'bedAdditionBatchId',
    'admissionId',
    'replayed',
    'queueCode',
    'queueId',
    'department',
    'isActive',
    'unresolvedTokenCount',
    'displayNumber',
    'fromStatus',
    'toStatus',
    'fromPriority',
    'toPriority',
    'version',
    'cleaningConfirmed',
    'staffAndEquipmentReady',
    'missedCallCount',
    'dischargedAdmissionCount',
    'adminOperation',
    'changedFields',
    'previousDesks',
    'practiceDesks',
    'previousVehicles',
    'practiceVehicles',
    'accountType',
    'savedCity',
    'invitationId',
    'codePrefix',
    'role',
    'hospitalCode',
    'expiresAt',
})

MAX_BEDS_PER_BATCH = 50
DEFAULT_WARD_BED_PREFIX = {
    Ward.WardType.ICU: 'ICU',
    Ward.WardType.HDU: 'HDU',
    Ward.WardType.GENERAL: 'GEN',
}
BED_NUMBER_PATTERN = re.compile(r'^([A-Za-z]+)-(\d+)$')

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

UNRESOLVED_TOKEN_STATUSES = frozenset({
    OpdToken.Status.WAITING,
    OpdToken.Status.CALLED,
    OpdToken.Status.TEMPORARILY_UNAVAILABLE,
    OpdToken.Status.IN_CONSULTATION,
})

ALLOWED_HOSPITAL_PROFILE_FIELDS = frozenset({
    'name',
    'area',
    'city',
    'avgOpdWaitMins',
    'latitude',
    'longitude',
})

ALLOWED_QUEUE_UPDATE_FIELDS = frozenset({
    'name',
    'department',
    'isActive',
})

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
    def __init__(self, message, *, reason_code='FORBIDDEN', target_hospital=None):
        super().__init__(message)
        self.reason_code = reason_code
        self.target_hospital = target_hospital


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
    def __init__(self, message, *, reason_code='FORBIDDEN', target_hospital=None):
        super().__init__(message)
        self.reason_code = reason_code
        self.target_hospital = target_hospital


class QueueValidationError(OpdServiceError):
    pass


class AuditValidationError(Exception):
    pass


class AccessProfileError(Exception):
    """Raised when an account cannot be resolved cleanly to a single active profile."""

    def __init__(self, message, *, reason_code='MISSING_PROFILE'):
        super().__init__(message)
        self.reason_code = reason_code


class SignupValidationError(Exception):
    pass


class SignupConflictError(Exception):
    pass


class InvitationServiceError(Exception):
    """Base domain error for staff invitation workflows."""


class InvitationValidationError(InvitationServiceError):
    pass


class InvitationNotFoundError(InvitationServiceError):
    pass


class InvitationConflictError(InvitationServiceError):
    pass


class InvitationPermissionError(InvitationServiceError):
    def __init__(self, message, *, reason_code='ROLE_NOT_AUTHORIZED', target_hospital=None):
        super().__init__(message)
        self.reason_code = reason_code
        self.target_hospital = target_hospital


HOSPITAL_API_INVITATION_ROLES = frozenset({
    StaffInvitation.Role.TRIAGE_NURSE,
    StaffInvitation.Role.DOCTOR,
})

OPERATOR_INVITATION_ROLES = frozenset({
    StaffInvitation.Role.TRIAGE_NURSE,
    StaffInvitation.Role.DOCTOR,
    StaffInvitation.Role.HOSPITAL_ADMIN,
})

ALLOWED_INVITATION_CREATE_FIELDS = frozenset({
    'role',
    'intendedEmail',
    'expiresHours',
})

ALLOWED_INVITE_VERIFY_FIELDS = frozenset({
    'invitationCode',
    'email',
})

ALLOWED_INVITE_REDEEM_FIELDS = frozenset({
    'invitationCode',
    'email',
    'verificationCode',
    'username',
    'password',
})

INVITATION_PREFIX_LENGTH = 8
MIN_INVITATION_EXPIRES_HOURS = 1
MAX_INVITATION_EXPIRES_HOURS = 168
EMAIL_VERIFICATION_TTL_MINUTES = 10
MAX_EMAIL_VERIFICATION_ATTEMPTS = 5
GENERIC_INVITATION_ERROR = (
    'Invalid or expired invitation details. Please check your code, email address, '
    'and verification code.'
)


@dataclass(frozen=True)
class ResolvedAccessProfile:
    user: object
    account_type: str  # 'STAFF' | 'PUBLIC'
    role: str  # StaffProfile.Role value or 'PUBLIC_USER'
    hospital: Hospital | None
    staff_profile: StaffProfile | None = None
    public_profile: PublicUserProfile | None = None
    saved_city: str | None = None


def resolve_user_access_profile(user) -> ResolvedAccessProfile:
    """Centralized fail-closed resolver for StaffProfile vs PublicUserProfile.

    Rejects inactive users, users with neither profile, users with BOTH profiles,
    and non-CITY_AUTHORITY staff accounts missing a hospital link.
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        raise AccessProfileError(
            'Authentication required.',
            reason_code='MISSING_PROFILE',
        )

    if not getattr(user, 'is_active', False):
        raise AccessProfileError(
            'This account is disabled.',
            reason_code='ACCOUNT_DISABLED',
        )

    staff_profile = (
        StaffProfile.objects.select_related('hospital')
        .filter(user=user)
        .first()
    )
    public_profile = PublicUserProfile.objects.filter(user=user).first()

    if staff_profile is not None and public_profile is not None:
        raise AccessProfileError(
            'Account has conflicting access profiles. Please contact an administrator.',
            reason_code='CONFLICTING_PROFILES',
        )

    if staff_profile is None and public_profile is None:
        raise AccessProfileError(
            'Account has no assigned access profile. Please contact an administrator.',
            reason_code='MISSING_PROFILE',
        )

    if staff_profile is not None:
        if settings.HOSTED and staff_profile.role == StaffProfile.Role.CITY_AUTHORITY:
            if not staff_profile.managed_city_id or staff_profile.hospital_id:
                raise AccessProfileError('A city assignment is required.', reason_code='INVALID_STAFF_PROFILE')
        if settings.HOSTED_PORTFOLIO and staff_profile.hospital_id and not site_allowed(staff_profile.hospital):
            raise AccessProfileError('Invalid practice assignment.', reason_code='INVALID_STAFF_PROFILE')
        if (
            staff_profile.role != StaffProfile.Role.CITY_AUTHORITY
            and staff_profile.hospital_id is None
        ):
            raise AccessProfileError(
                'Staff account is missing a hospital assignment.',
                reason_code='INVALID_STAFF_PROFILE',
            )
        return ResolvedAccessProfile(
            user=user,
            account_type='STAFF',
            role=staff_profile.role,
            hospital=staff_profile.hospital,
            staff_profile=staff_profile,
        )

    return ResolvedAccessProfile(
        user=user,
        account_type='PUBLIC',
        role='PUBLIC_USER',
        hospital=None,
        public_profile=public_profile,
        saved_city=public_profile.saved_city,
    )


def signup_public_user(
    *,
    username,
    password,
    password_confirm,
    city,
    request_meta=None,
) -> dict:
    """Create a non-staff PublicUserProfile account with strict validation and auditing."""
    if not isinstance(username, str) or not username.strip():
        raise SignupValidationError('username is required.')
    cleaned_username = username.strip()
    if len(cleaned_username) > 150:
        raise SignupValidationError('username must be 150 characters or fewer.')

    if not isinstance(city, str) or not city.strip():
        raise SignupValidationError('city is required.')
    raw_city_text = city.strip()
    if len(raw_city_text) > 120:
        raise SignupValidationError('city must be 120 characters or fewer.')
    _, cleaned_city = resolve_city_for_storage(raw_city_text)
    if len(cleaned_city) > 120:
        raise SignupValidationError('city must be 120 characters or fewer.')

    if not isinstance(password, str) or not password:
        raise SignupValidationError('password is required.')
    if not isinstance(password_confirm, str) or not password_confirm:
        raise SignupValidationError('passwordConfirm is required.')
    if password != password_confirm:
        raise SignupValidationError('Passwords do not match.')

    user_model = get_user_model()
    if user_model.objects.filter(username__iexact=cleaned_username).exists():
        raise SignupConflictError('An account with this username already exists.')

    candidate = user_model(username=cleaned_username)
    try:
        validate_password(password, user=candidate)
    except DjangoValidationError as exc:
        raise SignupValidationError(' '.join(exc.messages)) from exc

    meta = request_meta or {}
    try:
        with transaction.atomic():
            user = user_model.objects.create_user(
                username=cleaned_username,
                password=password,
                is_staff=False,
                is_superuser=False,
            )
            profile = PublicUserProfile.objects.create(
                user=user,
                saved_city=cleaned_city,
            )
            record_audit_event(
                action=AuditEvent.Action.USER_SIGNED_UP,
                outcome=AuditEvent.Outcome.SUCCESS,
                hospital=None,
                actor=user,
                actor_username=user.username,
                actor_role='PUBLIC_USER',
                target_type='USER',
                target_id=str(user.id),
                request_path=meta.get('request_path', ''),
                source_ip=meta.get('source_ip'),
                metadata={
                    'accountType': 'PUBLIC_USER',
                    'savedCity': cleaned_city,
                },
            )
    except IntegrityError as exc:
        raise SignupConflictError('An account with this username already exists.') from exc

    return {
        'username': user.username,
        'role': 'PUBLIC_USER',
        'hospitalCode': None,
        'savedCity': profile.saved_city,
    }


def extract_client_ip(request):
    """Extract a valid REMOTE_ADDR IP string, or None if unavailable/invalid."""
    if request is None:
        return None
    raw_ip = (request.META.get('REMOTE_ADDR') or '').strip()
    if not raw_ip:
        return None
    try:
        return str(ipaddress.ip_address(raw_ip))
    except ValueError:
        return None


def sanitize_audit_metadata(metadata):
    """Strip every key outside AUDIT_METADATA_ALLOWLIST so PII/secrets never enter AuditEvent."""
    if not isinstance(metadata, dict):
        return {}
    return {
        key: value
        for key, value in metadata.items()
        if key in AUDIT_METADATA_ALLOWLIST
    }


def record_audit_event(
    *,
    action,
    outcome,
    hospital=None,
    actor=None,
    profile=None,
    actor_username=None,
    actor_role=None,
    reason_code='',
    target_type='',
    target_id='',
    request_path='',
    source_ip=None,
    metadata=None,
):
    """Create an append-only AuditEvent (fail-closed when called inside atomic())."""
    resolved_username = (
        actor_username
        if actor_username is not None
        else (getattr(actor, 'username', '') if actor is not None else '')
    )
    resolved_role = (
        actor_role
        if actor_role is not None
        else (profile.role if profile is not None else 'ANONYMOUS')
    )
    resolved_hospital = (
        hospital
        if hospital is not None
        else (profile.hospital if profile is not None else None)
    )

    event = AuditEvent.objects.create(
        hospital=resolved_hospital,
        actor=actor if (actor is not None and getattr(actor, 'is_authenticated', False)) else None,
        actor_username=str(resolved_username or '')[:150],
        actor_role=str(resolved_role or 'ANONYMOUS')[:32],
        action=action,
        outcome=outcome,
        reason_code=str(reason_code or '')[:64],
        target_type=str(target_type or '')[:32],
        target_id=str(target_id or '')[:64],
        request_path=str(request_path or '')[:255],
        source_ip=source_ip,
        metadata=sanitize_audit_metadata(metadata),
    )
    notify_after_commit(event)
    return event


def record_security_audit_event(**kwargs):
    """Best-effort security audit logger for LOGIN_FAILED and ACCESS_DENIED.

    Failures are logged server-side without changing the HTTP 401/403 decision.
    """
    try:
        return record_audit_event(**kwargs)
    except Exception:
        logger.exception(
            'Failed to persist security audit event action=%s outcome=%s',
            kwargs.get('action'),
            kwargs.get('outcome'),
        )
        return None


def list_hospital_audit_events(hospital_code, *, action=None, outcome=None, limit=50):
    """Return newest-first AuditEvent rows scoped strictly to one hospital."""
    cleaned_action = None
    if action is not None and str(action).strip() != '':
        normalized = str(action).strip().upper()
        if normalized not in AuditEvent.Action.values:
            raise AuditValidationError('Invalid action filter.')
        cleaned_action = normalized

    cleaned_outcome = None
    if outcome is not None and str(outcome).strip() != '':
        normalized = str(outcome).strip().upper()
        if normalized not in AuditEvent.Outcome.values:
            raise AuditValidationError('Invalid outcome filter.')
        cleaned_outcome = normalized

    if limit is None or str(limit).strip() == '':
        resolved_limit = 50
    else:
        try:
            resolved_limit = int(limit)
        except (TypeError, ValueError) as exc:
            raise AuditValidationError('limit must be an integer between 1 and 200.') from exc
        if resolved_limit < 1 or resolved_limit > 200:
            raise AuditValidationError('limit must be an integer between 1 and 200.')

    qs = (
        AuditEvent.objects.select_related('hospital')
        .filter(hospital__code=hospital_code, hospital__isnull=False)
        .order_by('-created_at', '-id')
    )
    if cleaned_action:
        qs = qs.filter(action=cleaned_action)
    if cleaned_outcome:
        qs = qs.filter(outcome=cleaned_outcome)

    events = list(qs[:resolved_limit])
    return {
        'hospitalCode': hospital_code,
        'count': len(events),
        'events': [
            {
                'id': str(event.id),
                'createdAt': format_utc_iso(event.created_at),
                'hospitalCode': event.hospital.code,
                'actorUsername': event.actor_username,
                'actorRole': event.actor_role,
                'action': event.action,
                'outcome': event.outcome,
                'reasonCode': event.reason_code,
                'targetType': event.target_type,
                'targetId': event.target_id,
                'requestPath': event.request_path,
                'sourceIp': event.source_ip,
                'metadata': event.metadata,
            }
            for event in events
        ],
    }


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


def _practice_label(value):
    # Preserve stored names while displaying older practice fixtures consistently.
    return (value.replace('CareGrid Demo — ', 'CareGrid — ')
            .replace('South Demo Campus', 'South Campus')
            .replace(' Demo Sector', ' Sector'))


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


def normalize_validated_coordinates(latitude, longitude):
    """Return (float_lat, float_lon) only when both values are finite and in range.

    Half-pairs, None, booleans, strings, NaN/Infinity, or out-of-range values
    return (None, None) so public output never leaks partial or corrupt coordinates.
    """
    if latitude is None or longitude is None:
        return None, None
    if isinstance(latitude, bool) or isinstance(longitude, bool):
        return None, None
    if not isinstance(latitude, (int, float, Decimal)) or not isinstance(
        longitude, (int, float, Decimal)
    ):
        return None, None
    try:
        lat = float(latitude)
        lon = float(longitude)
    except (TypeError, ValueError):
        return None, None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None, None
    if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
        return None, None
    return lat, lon


def _validate_coordinate_input(value, *, name, min_value, max_value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise BadRequestError(f'{name} must be a finite number between {min_value} and {max_value}.')
    if not math.isfinite(value):
        raise BadRequestError(f'{name} must be a finite number between {min_value} and {max_value}.')
    if value < min_value or value > max_value:
        raise BadRequestError(f'{name} must be between {min_value} and {max_value}.')
    try:
        return Decimal(str(value)).quantize(Decimal('0.000001'), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError) as exc:
        raise BadRequestError(f'{name} must be a valid decimal coordinate.') from exc


def get_public_cities_payload() -> dict:
    """Return deduplicated active cities with backward-compatible names and cityOptions."""
    rows = (
        active_sites()
        .values_list('city_id', 'city')
        .distinct()
    )
    options_by_id: dict[str, dict] = {}
    for raw_city_id, raw_city in rows:
        cleaned_id = normalize_city_name(raw_city_id).lower()
        normalized_name = normalize_city_name(raw_city)

        canonical = CANONICAL_CITIES_BY_ID.get(cleaned_id)
        if canonical is None and normalized_name:
            inferred_id = infer_city_id_silent(normalized_name)
            canonical = CANONICAL_CITIES_BY_ID.get(inferred_id)

        if canonical is not None:
            options_by_id[canonical.city_id] = serialize_canonical_city(canonical)
            continue

        if not normalized_name:
            continue

        key = cleaned_id or slugify_city_id(normalized_name)
        existing = options_by_id.get(key)
        # Prefer capitalized variants when case duplicates exist (e.g. "Pune" over "pune").
        if existing is None or (
            existing['name'] == existing['name'].lower()
            and normalized_name != normalized_name.lower()
        ):
            options_by_id[key] = {
                'cityId': key,
                'name': normalized_name,
                'state': '',
            }

    city_options = sorted(options_by_id.values(), key=lambda item: item['name'].lower())
    return {
        'cities': [item['name'] for item in city_options],
        'cityOptions': city_options,
    }


def get_public_cities() -> list[str]:
    """Return sorted, distinct, normalized cities that have active hospitals."""
    return get_public_cities_payload()['cities']


def get_city_availability_payload(city=None, city_id=None) -> dict:
    """Fetch active hospitals with ICU/HDU/General bed totals in a single SQL query."""
    resolution = resolve_city_query(raw_city=city, raw_city_id=city_id)
    hospital_qs = active_sites()

    if resolution.kind != 'empty':
        # Normalize whitespace + punctuation spacing inside PostgreSQL in 1 SQL query.
        norm_expr = Lower(
            Trim(
                Func(
                    Func(
                        Func(
                            Func(
                                F('city'),
                                Value(r'\s*,\s*'),
                                Value(', '),
                                Value('g'),
                                function='REGEXP_REPLACE',
                            ),
                            Value(r'\s*\(\s*'),
                            Value(' ('),
                            Value('g'),
                            function='REGEXP_REPLACE',
                        ),
                        Value(r'\s*\)\s*'),
                        Value(') '),
                        Value('g'),
                        function='REGEXP_REPLACE',
                    ),
                    Value(r'\s+'),
                    Value(' '),
                    Value('g'),
                    function='REGEXP_REPLACE',
                )
            )
        )
        if resolution.kind == 'canonical':
            hospital_qs = hospital_qs.annotate(_norm_city_key=norm_expr).filter(
                Q(city_id=resolution.city_id)
                | (Q(city_id='') & Q(_norm_city_key__in=resolution.alias_keys))
            )
        elif resolution.kind == 'custom_id':
            hospital_qs = hospital_qs.filter(city_id=resolution.city_id)
        else:
            alias_key = normalize_alias_key(resolution.normalized_input)
            hospital_qs = hospital_qs.annotate(_norm_city_key=norm_expr).filter(
                Q(_norm_city_key=alias_key)
                | (Q(city_id=resolution.city_id) & ~Q(city_id=''))
            )

    bed_counts = hospital_qs.annotate(
        icu_available=Count(
            'wards__beds',
            filter=Q(
                wards__ward_type=Ward.WardType.ICU,
                wards__beds__status=Bed.BedStatus.AVAILABLE,
            ),
        ),
        icu_total=Count(
            'wards__beds',
            filter=(
                Q(wards__ward_type=Ward.WardType.ICU)
                & ~Q(wards__beds__status=Bed.BedStatus.PENDING_CHECK)
            ),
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
            filter=(
                Q(wards__ward_type=Ward.WardType.HDU)
                & ~Q(wards__beds__status=Bed.BedStatus.PENDING_CHECK)
            ),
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
            filter=(
                Q(wards__ward_type=Ward.WardType.GENERAL)
                & ~Q(wards__beds__status=Bed.BedStatus.PENDING_CHECK)
            ),
        ),
        latest_bed_updated_at=Max(
            'wards__beds__updated_at',
            filter=~Q(wards__beds__status=Bed.BedStatus.PENDING_CHECK),
        ),
    ).order_by('distance_km', 'name').values(
        'code',
        'name',
        'area',
        'distance_km',
        'latitude',
        'longitude',
        'avg_opd_wait_mins',
        'practice_opd_desks',
        'public_status_paused',
        'public_pause_reason',
        'public_paused_at',
        'updated_at',
        'latest_bed_updated_at',
        'icu_available',
        'icu_total',
        'hdu_available',
        'hdu_total',
        'general_available',
        'general_total',
    )

    # Count receipts separately so joining beds and queues cannot multiply either count.
    practice = practice_enabled()
    queue_stats = {}
    if practice:
        today = Q(tokens__service_date=timezone.localdate())
        queues = (
            OpdQueue.objects.filter(hospital__in=hospital_qs, is_active=True)
            .order_by().values('hospital__code')
            .annotate(
                waiting=Count('tokens', filter=today & Q(tokens__status=OpdToken.Status.WAITING)),
                queue_changed=Max('updated_at'),
                token_changed=Max('tokens__updated_at', filter=today),
            )
        )
        queue_stats = {item['hospital__code']: item for item in queues}

    reports = reports_for([row['code'] for row in bed_counts if not row['public_status_paused']]) if practice else {}
    hospitals = []
    reporting_timestamps = []
    for row in bed_counts:
        is_paused = bool(row['public_status_paused'])
        lat, lon = normalize_validated_coordinates(row['latitude'], row['longitude'])
        if is_paused:
            hospitals.append({
                'id': row['code'],
                'name': _practice_label(row['name']),
                'area': _practice_label(row['area']),
                'distanceKm': float(row['distance_km']),
                'latitude': lat,
                'longitude': lon,
                'emergencyPhone': 'Contact unavailable',
                'beds': {
                    'icu': {'available': None, 'total': None},
                    'hdu': {'available': None, 'total': None},
                    'general': {'available': None, 'total': None},
                },
                'avgOpdWaitMins': None if practice else row['avg_opd_wait_mins'],
                'status': 'PAUSED',
                'publicStatusPaused': True,
                'publicNotice': (row['public_pause_reason'] or '').strip() or DEFAULT_PUBLIC_PAUSE_NOTICE,
                'publicPausedAt': format_utc_iso(row['public_paused_at']),
                'lastUpdated': None,
            })
        else:
            candidates = [
                ts for ts in (row['updated_at'], row['latest_bed_updated_at']) if ts is not None
            ]
            wait_minutes = row['avg_opd_wait_mins']
            practice_fields = {}
            if practice:
                practice_fields['report'] = reports[row['code']]
                wait_minutes = None
                desks = row['practice_opd_desks']
                stats = queue_stats.get(row['code'])
                if desks:
                    practice_fields['practiceDesks'] = desks
                    if stats:
                        practice_fields['practiceWaiting'] = stats['waiting']
                        wait_minutes = math.ceil(10 * stats['waiting'] / desks)
                        candidates.extend(ts for ts in (stats['queue_changed'], stats['token_changed']) if ts)
            last_updated_dt = max(candidates) if candidates else None
            if last_updated_dt is not None:
                reporting_timestamps.append(last_updated_dt)
            hospitals.append({
                'id': row['code'],
                'name': _practice_label(row['name']),
                'area': _practice_label(row['area']),
                'distanceKm': float(row['distance_km']),
                'latitude': lat,
                'longitude': lon,
                'emergencyPhone': 'Contact unavailable',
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
                **practice_fields,
                'avgOpdWaitMins': wait_minutes,
                'status': compute_hospital_status(row['icu_available'], row['icu_total']),
                'publicStatusPaused': False,
                'publicNotice': None,
                'publicPausedAt': None,
                'lastUpdated': format_utc_iso(last_updated_dt),
            })

    updated_at = (
        format_utc_iso(max(reporting_timestamps)) if reporting_timestamps else None
    )

    return {
        'updatedAt': updated_at,
        'hospitals': hospitals,
    }


def set_hospital_public_visibility(
    hospital_code,
    *,
    paused,
    reason='',
    user,
    profile,
    request_path='',
    source_ip=None,
):
    """Atomically pause or resume a hospital's public bed availability feed."""
    if (
        profile is None
        or profile.role not in PUBLIC_VISIBILITY_ROLES
        or profile.hospital_id is None
        or profile.hospital.code != hospital_code
    ):
        raise BedPermissionError(
            'Only a hospital administrator or triage nurse can pause or resume public availability.',
            reason_code='ROLE_NOT_AUTHORIZED',
        )

    if paused is not True and paused is not False:
        raise BadRequestError('paused must be a boolean (true or false).')

    cleaned_reason = str(reason or '').strip()
    if len(cleaned_reason) > 160:
        raise BadRequestError('reason must be 160 characters or fewer.')

    now = timezone.now()
    with transaction.atomic():
        try:
            hospital = Hospital.objects.select_for_update(of=('self',)).get(
                code=hospital_code,
                is_active=True,
            )
        except Hospital.DoesNotExist as exc:
            raise BedNotFoundError('Active hospital not found.') from exc

        previous_paused = hospital.public_status_paused
        if paused:
            hospital.public_status_paused = True
            hospital.public_pause_reason = cleaned_reason
            hospital.public_paused_at = now
            hospital.public_paused_by = user
            audit_action = AuditEvent.Action.PUBLIC_PORTAL_PAUSED
        else:
            hospital.public_status_paused = False
            hospital.public_pause_reason = ''
            hospital.public_paused_at = None
            hospital.public_paused_by = None
            audit_action = AuditEvent.Action.PUBLIC_PORTAL_RESUMED

        hospital.save(
            update_fields=[
                'public_status_paused',
                'public_pause_reason',
                'public_paused_at',
                'public_paused_by',
                'updated_at',
            ]
        )

        record_audit_event(
            action=audit_action,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=hospital,
            actor=user,
            profile=profile,
            target_type='HOSPITAL',
            target_id=str(hospital.id),
            request_path=request_path,
            source_ip=source_ip,
            metadata={
                'fromStatus': 'PAUSED' if previous_paused else 'LIVE',
                'toStatus': 'PAUSED' if hospital.public_status_paused else 'LIVE',
            },
        )
        return hospital


def _serialize_hospital_profile(hospital):
    lat, lon = normalize_validated_coordinates(hospital.latitude, hospital.longitude)
    return {
        'code': hospital.code,
        'name': _practice_label(hospital.name),
        'area': _practice_label(hospital.area),
        'city': hospital.city,
        'cityId': hospital.city_id,
        'emergencyPhone': 'Contact unavailable',
        'avgOpdWaitMins': hospital.avg_opd_wait_mins,
        'distanceKm': float(hospital.distance_km),
        'latitude': lat,
        'longitude': lon,
        'isActive': hospital.is_active,
        'publicStatusPaused': hospital.public_status_paused,
        'publicPauseReason': hospital.public_pause_reason,
        'publicPausedAt': format_utc_iso(hospital.public_paused_at),
        'updatedAt': format_utc_iso(hospital.updated_at),
    }


def get_hospital_profile(hospital_code):
    """Return profile metadata for an active hospital."""
    hospital = Hospital.objects.filter(code=hospital_code, is_active=True).first()
    if hospital is None:
        raise BedNotFoundError('Active hospital not found.')
    return _serialize_hospital_profile(hospital)


def update_hospital_profile(
    hospital_code,
    *,
    payload,
    user,
    profile,
    request_meta=None,
):
    """Update strictly allowlisted hospital profile fields with fail-closed auditing."""
    if (
        profile is None
        or profile.role != StaffProfile.Role.HOSPITAL_ADMIN
        or profile.hospital_id is None
        or profile.hospital.code != hospital_code
    ):
        raise BedPermissionError(
            'Only a hospital administrator for this hospital can update its profile.',
            reason_code='ROLE_NOT_AUTHORIZED',
        )

    if not isinstance(payload, dict) or not payload:
        raise BadRequestError('Provide a JSON object with at least one editable profile field.')

    unexpected_fields = sorted(set(payload.keys()) - ALLOWED_HOSPITAL_PROFILE_FIELDS)
    if unexpected_fields:
        raise BadRequestError(
            'Unexpected or protected field(s): ' + ', '.join(unexpected_fields) + '.'
        )

    validated = {}
    if 'name' in payload:
        raw = payload['name']
        if not isinstance(raw, str) or not raw.strip():
            raise BadRequestError('name must be a non-empty string.')
        cleaned = raw.strip()
        if len(cleaned) > 200:
            raise BadRequestError('name must be 200 characters or fewer.')
        validated['name'] = cleaned

    if 'area' in payload:
        raw = payload['area']
        if not isinstance(raw, str) or not raw.strip():
            raise BadRequestError('area must be a non-empty string.')
        cleaned = raw.strip()
        if len(cleaned) > 120:
            raise BadRequestError('area must be 120 characters or fewer.')
        validated['area'] = cleaned

    if 'city' in payload:
        raw = payload['city']
        if not isinstance(raw, str):
            raise BadRequestError('city must be a non-empty string.')
        cleaned = normalize_city_name(raw)
        if not cleaned:
            raise BadRequestError('city must be a non-empty string.')
        if len(cleaned) > 120:
            raise BadRequestError('city must be 120 characters or fewer.')
        resolved_city_id, resolved_city_name = resolve_city_for_storage(cleaned)
        if len(resolved_city_name) > 120:
            raise BadRequestError('city must be 120 characters or fewer.')
        validated['city'] = resolved_city_name
        validated['city_id'] = resolved_city_id

    if 'avgOpdWaitMins' in payload:
        raw = payload['avgOpdWaitMins']
        if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0 or raw > 1440:
            raise BadRequestError('avgOpdWaitMins must be an integer between 0 and 1440.')
        validated['avg_opd_wait_mins'] = raw

    has_lat = 'latitude' in payload
    has_lon = 'longitude' in payload
    has_coord_pair = has_lat and has_lon
    if has_lat != has_lon:
        raise BadRequestError('Both latitude and longitude must be provided together.')
    if has_coord_pair:
        raw_lat = payload['latitude']
        raw_lon = payload['longitude']
        if raw_lat is None and raw_lon is None:
            validated['latitude'] = None
            validated['longitude'] = None
        elif raw_lat is None or raw_lon is None:
            raise BadRequestError(
                'Both latitude and longitude must be finite numbers or both null.'
            )
        else:
            validated['latitude'] = _validate_coordinate_input(
                raw_lat, name='latitude', min_value=-90.0, max_value=90.0
            )
            validated['longitude'] = _validate_coordinate_input(
                raw_lon, name='longitude', min_value=-180.0, max_value=180.0
            )

    has_fresh_coords = (
        has_coord_pair
        and validated['latitude'] is not None
        and validated['longitude'] is not None
    )

    meta = request_meta or {}
    field_to_api_name = {
        'name': 'name',
        'area': 'area',
        'city': 'city',
        'avg_opd_wait_mins': 'avgOpdWaitMins',
        'latitude': 'latitude',
        'longitude': 'longitude',
    }

    with transaction.atomic():
        try:
            hospital = Hospital.objects.select_for_update(of=('self',)).get(
                code=hospital_code,
                is_active=True,
            )
        except Hospital.DoesNotExist as exc:
            raise BedNotFoundError('Active hospital not found.') from exc

        if hospital.id != profile.hospital_id:
            raise BedPermissionError(
                'You do not have permission to update another hospital profile.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=hospital,
            )

        changed_api_fields = set()
        update_fields = []
        for model_field, next_value in validated.items():
            if getattr(hospital, model_field) != next_value:
                setattr(hospital, model_field, next_value)
                update_fields.append(model_field)
                if model_field in field_to_api_name:
                    changed_api_fields.add(field_to_api_name[model_field])

        location_changed = ('city' in update_fields) or ('area' in update_fields)
        if location_changed and not has_fresh_coords:
            if hospital.latitude is not None or hospital.longitude is not None:
                hospital.latitude = None
                hospital.longitude = None
                for coord_field in ('latitude', 'longitude'):
                    if coord_field not in update_fields:
                        update_fields.append(coord_field)
                    changed_api_fields.add(coord_field)

        if not update_fields:
            return _serialize_hospital_profile(hospital)

        update_fields.append('updated_at')
        hospital.save(update_fields=update_fields)
        record_audit_event(
            action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=hospital,
            actor=user,
            profile=profile,
            target_type='HOSPITAL',
            target_id=str(hospital.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'changedFields': sorted(changed_api_fields),
            },
        )
        return _serialize_hospital_profile(hospital)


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


def hold_bed(bed_id, user, profile, now=None, request_meta=None):
    """Atomically place a 15-minute hold on a bed using PostgreSQL FOR UPDATE."""
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()
    meta = request_meta or {}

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
                'You do not have permission to hold a bed at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=bed.ward.hospital,
            )

        if bed.status == Bed.BedStatus.PENDING_CHECK:
            raise BedConflictError(
                f'Bed {bed.bed_number} is PENDING_CHECK and requires readiness verification before it can be held.'
            )

        if bed.status != Bed.BedStatus.AVAILABLE and not _is_hold_expired(bed, current_time):
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be held.'
            )

        from_status = bed.status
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
        record_audit_event(
            action=AuditEvent.Action.BED_HELD,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=bed.ward.hospital,
            actor=user,
            profile=profile,
            target_type='BED',
            target_id=str(bed.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'bedNumber': bed.bed_number,
                'wardType': bed.ward.ward_type,
                'fromStatus': from_status,
                'toStatus': bed.status,
                'version': bed.version,
            },
        )
        return bed


def _fetch_existing_admission(
    idempotency_key,
    profile,
    *,
    expected_bed_id,
    expected_patient_reference,
):
    existing = (
        Admission.objects.select_related('hospital', 'bed', 'bed__ward', 'admitted_by')
        .filter(idempotency_key=idempotency_key)
        .first()
    )
    if existing is None:
        return None
    # Enforce hospital scope first so 403 never leaks another hospital's admission.
    if existing.hospital_id != profile.hospital_id:
        raise BedPermissionError(
            'This Idempotency-Key belongs to another hospital.',
            reason_code='HOSPITAL_SCOPE_DENIED',
            target_hospital=existing.hospital,
        )
    if (
        existing.bed_id != expected_bed_id
        or existing.patient_reference != expected_patient_reference
    ):
        raise BedConflictError(
            'Idempotency-Key has already been used for a different admission request.'
        )
    return existing


def _record_replayed_admission_audit(existing, user, profile, meta):
    record_audit_event(
        action=AuditEvent.Action.PATIENT_ADMITTED,
        outcome=AuditEvent.Outcome.SUCCESS,
        hospital=existing.hospital,
        actor=user,
        profile=profile,
        target_type='ADMISSION',
        target_id=str(existing.id),
        request_path=meta.get('request_path', ''),
        source_ip=meta.get('source_ip'),
        metadata={
            'bedNumber': existing.bed.bed_number,
            'wardType': existing.bed.ward.ward_type,
            'admissionId': str(existing.id),
            'replayed': True,
            'version': existing.bed.version,
        },
    )


def admit_patient(
    bed_id,
    patient_reference,
    idempotency_key,
    user,
    profile,
    now=None,
    request_meta=None,
):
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

    try:
        bed_uuid = bed_id if isinstance(bed_id, uuid.UUID) else uuid.UUID(str(bed_id))
    except (ValueError, TypeError) as exc:
        raise BadRequestError('bedId must be a valid UUID.') from exc

    current_time = now or timezone.now()
    meta = request_meta or {}

    with transaction.atomic():
        # Fast-path replay check (scope first, then exact bedId + patientReference match).
        existing = _fetch_existing_admission(
            cleaned_key,
            profile,
            expected_bed_id=bed_uuid,
            expected_patient_reference=cleaned_ref,
        )
        if existing is not None:
            _record_replayed_admission_audit(existing, user, profile, meta)
            return existing, False

        try:
            bed = (
                Bed.objects.select_for_update(of=('self',))
                .select_related('ward', 'ward__hospital')
                .get(id=bed_uuid)
            )
        except Bed.DoesNotExist as exc:
            raise BedNotFoundError('Bed not found.') from exc

        if bed.ward.hospital_id != profile.hospital_id:
            raise BedPermissionError(
                'You do not have permission to admit a patient at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=bed.ward.hospital,
            )

        # Re-check after acquiring the Bed row lock: a concurrent identical request
        # may have committed its Admission right before releasing this lock.
        existing = _fetch_existing_admission(
            cleaned_key,
            profile,
            expected_bed_id=bed_uuid,
            expected_patient_reference=cleaned_ref,
        )
        if existing is not None:
            _record_replayed_admission_audit(existing, user, profile, meta)
            return existing, False

        if bed.status == Bed.BedStatus.PENDING_CHECK:
            raise BedConflictError(
                f'Bed {bed.bed_number} is PENDING_CHECK and requires readiness verification before a patient can be admitted.'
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

        from_status = bed.status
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
            # Race-recovery replay check validates scope + exact bedId + patientReference too.
            existing = _fetch_existing_admission(
                cleaned_key,
                profile,
                expected_bed_id=bed_uuid,
                expected_patient_reference=cleaned_ref,
            )
            if existing is not None:
                _record_replayed_admission_audit(existing, user, profile, meta)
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
        record_audit_event(
            action=AuditEvent.Action.PATIENT_ADMITTED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=bed.ward.hospital,
            actor=user,
            profile=profile,
            target_type='ADMISSION',
            target_id=str(admission.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'bedNumber': bed.bed_number,
                'wardType': bed.ward.ward_type,
                'admissionId': str(admission.id),
                'replayed': False,
                'fromStatus': from_status,
                'toStatus': bed.status,
                'version': bed.version,
            },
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
            'Only a triage nurse or hospital administrator can mark a bed ready.',
            reason_code='ROLE_NOT_AUTHORIZED',
        )


def release_bed_hold(bed_id, user, profile, now=None, request_meta=None):
    """Release a HELD bed back to AVAILABLE.

    Active holds can only be released by the hold owner or HOSPITAL_ADMIN.
    Expired holds can be released by any bed-managing role in the same hospital.
    """
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()
    meta = request_meta or {}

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
                'You do not have permission to release a bed hold at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=bed.ward.hospital,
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
                'Only the hold owner or a hospital administrator can release an active hold.',
                reason_code='HOLD_OWNER_REQUIRED',
                target_hospital=bed.ward.hospital,
            )

        from_status = bed.status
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
        record_audit_event(
            action=AuditEvent.Action.BED_HOLD_RELEASED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=bed.ward.hospital,
            actor=user,
            profile=profile,
            target_type='BED',
            target_id=str(bed.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'bedNumber': bed.bed_number,
                'wardType': bed.ward.ward_type,
                'fromStatus': from_status,
                'toStatus': bed.status,
                'version': bed.version,
            },
        )
        return bed


def discharge_bed(
    bed_id,
    user,
    profile,
    *,
    expected_bed_version,
    admission_id=None,
    no_active_admission_confirmed=False,
    now=None,
    request_meta=None,
):
    """Transition an OCCUPIED bed to CLEANING only when version and admission match.

    Locks Bed first, then Admission, to keep lock ordering consistent.
    Hospital scope (403) is always checked before payload/status/version checks.
    """
    _assert_can_manage_beds(profile)
    current_time = now or timezone.now()
    meta = request_meta or {}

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
                'You do not have permission to discharge a bed at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=bed.ward.hospital,
            )

        if (
            not isinstance(expected_bed_version, int)
            or isinstance(expected_bed_version, bool)
            or expected_bed_version < 1
        ):
            raise BadRequestError(
                'expectedBedVersion is required and must be a positive integer.'
            )

        expected_admission_uuid = None
        if admission_id is not None:
            try:
                expected_admission_uuid = uuid.UUID(str(admission_id))
            except (ValueError, TypeError) as exc:
                raise BadRequestError('admissionId must be a valid UUID or null.') from exc

        if bed.status != Bed.BedStatus.OCCUPIED:
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be discharged.'
            )

        if bed.version != expected_bed_version:
            raise BedConflictError(
                f'Bed {bed.bed_number} changed (expected v{expected_bed_version}, current v{bed.version}). Refresh and verify before discharging.'
            )

        active_admissions = list(
            Admission.objects.select_for_update(of=('self',)).filter(
                bed_id=bed.id,
                status=Admission.Status.ACTIVE,
            )
        )

        if active_admissions:
            if expected_admission_uuid is None:
                raise BadRequestError(
                    'admissionId is required to discharge a bed with an active admission.'
                )
            matched_admissions = [
                adm for adm in active_admissions if adm.id == expected_admission_uuid
            ]
            if not matched_admissions:
                raise BedConflictError(
                    'The active admission for this bed does not match admissionId. Refresh and verify the current patient.'
                )
            discharged_ids = [str(adm.id) for adm in matched_admissions]
            Admission.objects.filter(
                id__in=[adm.id for adm in matched_admissions]
            ).update(
                status=Admission.Status.DISCHARGED,
                discharged_at=current_time,
                discharged_by=user,
            )
        else:
            if expected_admission_uuid is not None:
                raise BedConflictError(
                    'This bed no longer has that active admission. Refresh and verify before discharging.'
                )
            if no_active_admission_confirmed is not True:
                raise BadRequestError(
                    'noActiveAdmissionConfirmed must be true when discharging an occupied bed with no linked active admission.'
                )
            discharged_ids = []

        from_status = bed.status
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
        record_audit_event(
            action=AuditEvent.Action.BED_DISCHARGED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=bed.ward.hospital,
            actor=user,
            profile=profile,
            target_type='BED',
            target_id=str(bed.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'bedNumber': bed.bed_number,
                'wardType': bed.ward.ward_type,
                'fromStatus': from_status,
                'toStatus': bed.status,
                'version': bed.version,
                'dischargedAdmissionCount': len(discharged_ids),
            },
        )
        return bed, discharged_ids


def mark_bed_ready(
    bed_id,
    *,
    cleaning_confirmed,
    staff_and_equipment_ready,
    user,
    profile,
    request_meta=None,
):
    """Transition a CLEANING bed back to AVAILABLE after explicit staff attestation."""
    _assert_can_mark_bed_ready(profile)
    meta = request_meta or {}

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
                'You do not have permission to mark a bed ready at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=bed.ward.hospital,
            )

        if cleaning_confirmed is not True or staff_and_equipment_ready is not True:
            raise BadRequestError(
                'Both cleaningConfirmed and staffAndEquipmentReady must be true.'
            )

        if bed.status not in (Bed.BedStatus.CLEANING, Bed.BedStatus.PENDING_CHECK):
            raise BedConflictError(
                f'Bed {bed.bed_number} is currently {bed.status} and cannot be marked ready.'
            )

        from_status = bed.status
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
        record_audit_event(
            action=AuditEvent.Action.BED_MARKED_READY,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=bed.ward.hospital,
            actor=user,
            profile=profile,
            target_type='BED',
            target_id=str(bed.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'bedNumber': bed.bed_number,
                'wardType': bed.ward.ward_type,
                'fromStatus': from_status,
                'toStatus': bed.status,
                'version': bed.version,
                'cleaningConfirmed': True,
                'staffAndEquipmentReady': True,
            },
        )
        return bed


def _empty_capacity_counts():
    return {
        'physicalCapacity': 0,
        'operationalCapacity': 0,
        'availableCount': 0,
        'pendingCount': 0,
        'heldCount': 0,
        'occupiedCount': 0,
        'cleaningCount': 0,
    }


def _apply_bed_status_to_counts(counts, bed_status):
    counts['physicalCapacity'] += 1
    if bed_status == Bed.BedStatus.PENDING_CHECK:
        counts['pendingCount'] += 1
    else:
        counts['operationalCapacity'] += 1
        if bed_status == Bed.BedStatus.AVAILABLE:
            counts['availableCount'] += 1
        elif bed_status == Bed.BedStatus.HELD:
            counts['heldCount'] += 1
        elif bed_status == Bed.BedStatus.OCCUPIED:
            counts['occupiedCount'] += 1
        elif bed_status == Bed.BedStatus.CLEANING:
            counts['cleaningCount'] += 1


def _compute_ward_capacity_counts(ward):
    counts = _empty_capacity_counts()
    for bed_status in Bed.objects.filter(ward=ward).values_list('status', flat=True):
        _apply_bed_status_to_counts(counts, bed_status)
    return counts


def get_hospital_beds_payload(hospital_code):
    """Build protected hospital bed payload with separated physical/operational/pending counts."""
    hospital = Hospital.objects.filter(code=hospital_code, is_active=True).first()
    if hospital is None:
        raise BedNotFoundError('Active hospital not found.')

    wards = list(
        Ward.objects.filter(hospital=hospital).order_by('ward_type', 'name')
    )
    ward_entries = {
        ward.id: {
            'id': str(ward.id),
            'name': ward.name,
            'wardType': ward.ward_type,
            **_empty_capacity_counts(),
        }
        for ward in wards
    }
    summary = _empty_capacity_counts()

    active_admission_subquery = (
        Admission.objects.filter(
            bed_id=OuterRef('pk'),
            status=Admission.Status.ACTIVE,
        )
        .values('id')[:1]
    )

    beds = (
        Bed.objects.filter(ward__hospital=hospital)
        .select_related('ward', 'held_by')
        .annotate(active_admission_id=Subquery(active_admission_subquery))
        .order_by('ward__ward_type', 'ward__name', 'bed_number')
    )

    payload_beds = []
    for bed in beds:
        _apply_bed_status_to_counts(summary, bed.status)
        if bed.ward_id in ward_entries:
            _apply_bed_status_to_counts(ward_entries[bed.ward_id], bed.status)
        payload_beds.append({
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': bed.held_by.username if bed.held_by_id else None,
            'holdExpiresAt': format_utc_iso(bed.hold_expires_at),
            'updatedAt': format_utc_iso(bed.updated_at),
            'version': bed.version,
            'activeAdmissionId': (
                str(bed.active_admission_id) if bed.active_admission_id else None
            ),
        })

    return {
        'hospitalCode': hospital.code,
        'publicStatusPaused': hospital.public_status_paused,
        'publicPauseReason': hospital.public_pause_reason,
        'publicPausedAt': format_utc_iso(hospital.public_paused_at),
        'pendingCheckCount': summary['pendingCount'],
        'summary': summary,
        'wards': list(ward_entries.values()),
        'beds': payload_beds,
        'updatedAt': max((item['updatedAt'] for item in payload_beds), default=None),
    }


def _validate_bed_addition_quantity(raw_quantity):
    if (
        isinstance(raw_quantity, bool)
        or not isinstance(raw_quantity, int)
        or raw_quantity < 1
        or raw_quantity > MAX_BEDS_PER_BATCH
    ):
        raise BadRequestError(
            f'quantity must be an integer between 1 and {MAX_BEDS_PER_BATCH}.'
        )
    return raw_quantity


def _generate_next_bed_numbers(ward, existing_numbers, quantity):
    """Generate sequential bed numbers matching the ward's existing prefix/padding."""
    default_prefix = DEFAULT_WARD_BED_PREFIX.get(ward.ward_type, 'BED')
    prefix = default_prefix
    max_num = 0
    pad_width = 3
    prefix_counts = {}

    for raw_number in existing_numbers:
        match = BED_NUMBER_PATTERN.match(str(raw_number or '').strip())
        if not match:
            continue
        p = match.group(1).upper()
        digits = match.group(2)
        prefix_counts[p] = prefix_counts.get(p, 0) + 1
        num_val = int(digits)
        if num_val > max_num:
            max_num = num_val
        if len(digits) > pad_width:
            pad_width = len(digits)

    if prefix_counts:
        prefix = max(prefix_counts.items(), key=lambda item: (item[1], item[0] == default_prefix))[0]
        # Recompute max sequence strictly for the chosen prefix when mixed prefixes exist.
        max_num = 0
        pad_width = 3
        for raw_number in existing_numbers:
            match = BED_NUMBER_PATTERN.match(str(raw_number or '').strip())
            if match and match.group(1).upper() == prefix:
                digits = match.group(2)
                num_val = int(digits)
                if num_val > max_num:
                    max_num = num_val
                if len(digits) > pad_width:
                    pad_width = len(digits)

    existing_set = set(existing_numbers)
    generated = []
    seq = max_num + 1
    while len(generated) < quantity:
        candidate = f'{prefix}-{seq:0{pad_width}d}'
        if candidate not in existing_set:
            generated.append(candidate)
            existing_set.add(candidate)
        seq += 1
    return generated


def _fetch_existing_bed_batch(
    hospital_code,
    idempotency_key,
    profile,
    *,
    expected_ward_id,
    expected_quantity,
):
    batch = (
        BedAdditionBatch.objects.select_related('hospital', 'ward')
        .filter(hospital__code=hospital_code, idempotency_key=idempotency_key)
        .first()
    )
    if batch is None:
        return None
    if not can_allocate_beds(profile, batch.hospital):
        raise BedPermissionError(
            'This Idempotency-Key belongs to another hospital.',
            reason_code='HOSPITAL_SCOPE_DENIED',
            target_hospital=batch.hospital,
        )
    if batch.ward_id != expected_ward_id or batch.quantity != expected_quantity:
        raise BedConflictError(
            'Idempotency-Key has already been used for a different bed addition request.'
        )
    return batch


def _serialize_bed_batch_response(batch, *, replayed):
    beds = list(
        Bed.objects.filter(
            ward=batch.ward,
            bed_number__in=batch.bed_numbers,
        ).order_by('bed_number')
    )
    counts = _compute_ward_capacity_counts(batch.ward)
    return {
        'batchId': str(batch.id),
        'hospitalCode': batch.hospital.code,
        'wardId': str(batch.ward_id),
        'wardName': batch.ward.name,
        'wardType': batch.ward.ward_type,
        'quantity': batch.quantity,
        'status': Bed.BedStatus.PENDING_CHECK,
        'replayed': replayed,
        'bedNumbers': list(batch.bed_numbers),
        'beds': [
            {
                'id': str(b.id),
                'bedNumber': b.bed_number,
                'status': b.status,
            }
            for b in beds
        ],
        **counts,
    }


def add_beds_to_ward(
    hospital_code,
    ward_id,
    *,
    raw_quantity,
    raw_dry_run=False,
    idempotency_key='',
    user,
    profile,
    request_meta=None,
):
    """Add PENDING_CHECK beds to a ward safely, idempotently, and atomically.

    Returns (payload, created). created=False indicates replay or dryRun preview.
    """
    target = Hospital.objects.filter(code=hospital_code).first()
    if not can_allocate_beds(profile, target) or profile.user_id != user.pk:
        raise BedPermissionError(
            'Only the assigned hospital or city administrator can add beds.',
            reason_code='ROLE_NOT_AUTHORIZED',
        )

    if not isinstance(raw_dry_run, bool):
        raise BadRequestError('dryRun must be a boolean (true or false).')
    dry_run = raw_dry_run

    quantity = _validate_bed_addition_quantity(raw_quantity)

    cleaned_key = ''
    if not dry_run:
        if not isinstance(idempotency_key, str):
            raise BadRequestError('Idempotency-Key header is required.')
        cleaned_key = idempotency_key.strip()
        if not cleaned_key:
            raise BadRequestError('Idempotency-Key header is required.')
        if len(cleaned_key) > 128:
            raise BadRequestError('Idempotency-Key header must be 128 characters or fewer.')

    try:
        ward_uuid = ward_id if isinstance(ward_id, uuid.UUID) else uuid.UUID(str(ward_id))
    except (ValueError, TypeError) as exc:
        raise BadRequestError('wardId must be a valid UUID.') from exc

    meta = request_meta or {}

    with transaction.atomic():
        if not dry_run:
            # Fast-path replay check (scope first, then exact wardId + quantity match).
            existing = _fetch_existing_bed_batch(
                hospital_code,
                cleaned_key,
                profile,
                expected_ward_id=ward_uuid,
                expected_quantity=quantity,
            )
            if existing is not None:
                return _serialize_bed_batch_response(existing, replayed=True), False

        try:
            ward = (
                Ward.objects.select_for_update(of=('self',))
                .select_related('hospital')
                .get(id=ward_uuid)
            )
        except Ward.DoesNotExist as exc:
            raise BedNotFoundError('Ward not found.') from exc

        if ward.hospital_id != target.pk or not can_allocate_beds(profile, ward.hospital):
            raise BedPermissionError(
                'You do not have permission to add beds to a ward at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=ward.hospital,
            )

        if not ward.hospital.is_active:
            raise BedNotFoundError('Active hospital not found.')

        if not dry_run:
            # Re-check after acquiring the Ward lock so queued identical calls replay cleanly.
            existing = _fetch_existing_bed_batch(
                hospital_code,
                cleaned_key,
                profile,
                expected_ward_id=ward_uuid,
                expected_quantity=quantity,
            )
            if existing is not None:
                return _serialize_bed_batch_response(existing, replayed=True), False

        existing_rows = list(
            Bed.objects.filter(ward=ward).values_list('bed_number', 'status')
        )
        existing_numbers = [row[0] for row in existing_rows]
        proposed_numbers = _generate_next_bed_numbers(ward, existing_numbers, quantity)

        counts = _empty_capacity_counts()
        for _, bed_status in existing_rows:
            _apply_bed_status_to_counts(counts, bed_status)

        if dry_run:
            projected = {
                **counts,
                'physicalCapacity': counts['physicalCapacity'] + quantity,
                'pendingCount': counts['pendingCount'] + quantity,
            }
            return {
                'dryRun': True,
                'hospitalCode': ward.hospital.code,
                'wardId': str(ward.id),
                'wardName': ward.name,
                'wardType': ward.ward_type,
                'quantity': quantity,
                'status': Bed.BedStatus.PENDING_CHECK,
                'proposedBedNumbers': proposed_numbers,
                'currentCounts': counts,
                'projectedCounts': projected,
                **projected,
            }, False

        try:
            # Savepoint catches concurrent duplicate Idempotency-Key across wards in the same hospital.
            with transaction.atomic():
                batch = BedAdditionBatch.objects.create(
                    hospital=ward.hospital,
                    ward=ward,
                    idempotency_key=cleaned_key,
                    quantity=quantity,
                    bed_numbers=proposed_numbers,
                    created_by=user,
                )
        except IntegrityError:
            existing = _fetch_existing_bed_batch(
                hospital_code,
                cleaned_key,
                profile,
                expected_ward_id=ward_uuid,
                expected_quantity=quantity,
            )
            if existing is not None:
                return _serialize_bed_batch_response(existing, replayed=True), False
            raise

        created_beds = Bed.objects.bulk_create([
            Bed(
                ward=ward,
                bed_number=bed_number,
                status=Bed.BedStatus.PENDING_CHECK,
            )
            for bed_number in proposed_numbers
        ])

        record_audit_event(
            action=AuditEvent.Action.BEDS_ADDED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=ward.hospital,
            actor=user,
            profile=profile,
            target_type='WARD',
            target_id=str(ward.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'wardId': str(ward.id),
                'wardName': ward.name,
                'wardType': ward.ward_type,
                'quantity': quantity,
                'bedNumbers': proposed_numbers,
                'bedStatus': Bed.BedStatus.PENDING_CHECK,
                'bedAdditionBatchId': str(batch.id),
            },
        )

        updated_counts = {
            **counts,
            'physicalCapacity': counts['physicalCapacity'] + quantity,
            'pendingCount': counts['pendingCount'] + quantity,
        }
        return {
            'batchId': str(batch.id),
            'hospitalCode': ward.hospital.code,
            'wardId': str(ward.id),
            'wardName': ward.name,
            'wardType': ward.ward_type,
            'quantity': quantity,
            'status': Bed.BedStatus.PENDING_CHECK,
            'replayed': False,
            'bedNumbers': proposed_numbers,
            'beds': [
                {
                    'id': str(b.id),
                    'bedNumber': b.bed_number,
                    'status': b.status,
                }
                for b in created_beds
            ],
            **updated_counts,
        }, True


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
        'hospitalName': _practice_label(token.queue.hospital.name),
        'queueCode': token.queue.code,
        'department': token.queue.name,
        'status': token.status,
        'priority': OpdToken.Priority(token.priority).name,
        'serviceDate': token.service_date.isoformat(),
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
            'You do not have permission to access an OPD queue at another hospital.',
            reason_code='HOSPITAL_SCOPE_DENIED',
            target_hospital=queue.hospital,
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


def create_opd_queue(hospital_code, *, code, name, user=None, profile, request_meta=None):
    """Create a new OPD queue for a hospital (HOSPITAL_ADMIN of that hospital only)."""
    _assert_can_manage_queue(profile)
    if (
        profile.role != StaffProfile.Role.HOSPITAL_ADMIN
        or profile.hospital.code != hospital_code
    ):
        raise QueuePermissionError(
            'Only a hospital administrator for this hospital can create OPD queues.',
            reason_code='ROLE_NOT_AUTHORIZED',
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

    meta = request_meta or {}
    try:
        with transaction.atomic():
            queue = OpdQueue.objects.create(
                hospital=hospital,
                code=cleaned_code,
                name=cleaned_name,
            )
            record_audit_event(
                action=AuditEvent.Action.OPD_QUEUE_CREATED,
                outcome=AuditEvent.Outcome.SUCCESS,
                hospital=hospital,
                actor=user,
                profile=profile,
                target_type='OPD_QUEUE',
                target_id=str(queue.id),
                request_path=meta.get('request_path', ''),
                source_ip=meta.get('source_ip'),
                metadata={'queueCode': queue.code},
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


def _serialize_queue_with_today_counts(queue, today):
    counts = OpdToken.objects.filter(queue=queue, service_date=today).aggregate(
        waiting_count=Count('id', filter=Q(status=OpdToken.Status.WAITING)),
        called_count=Count('id', filter=Q(status=OpdToken.Status.CALLED)),
        in_consultation_count=Count('id', filter=Q(status=OpdToken.Status.IN_CONSULTATION)),
        temporarily_unavailable_count=Count(
            'id', filter=Q(status=OpdToken.Status.TEMPORARILY_UNAVAILABLE)
        ),
    )
    current_called = (
        OpdToken.objects.filter(
            queue=queue,
            service_date=today,
            status=OpdToken.Status.CALLED,
        )
        .order_by('-called_at', '-updated_at')
        .values_list('display_number', flat=True)
        .first()
    )
    return {
        'id': str(queue.id),
        'code': queue.code,
        'name': queue.name,
        'isActive': queue.is_active,
        'waitingCount': counts['waiting_count'],
        'calledCount': counts['called_count'],
        'inConsultationCount': counts['in_consultation_count'],
        'temporarilyUnavailableCount': counts['temporarily_unavailable_count'],
        'currentCalledDisplayNumber': current_called,
    }


def update_opd_queue(
    hospital_code,
    queue_id,
    *,
    payload,
    user,
    profile,
    request_meta=None,
):
    """Rename or safely activate/deactivate a hospital's OPD queue (HOSPITAL_ADMIN only).

    Deactivation is blocked (409 Conflict) while today (UTC) has unresolved tokens.
    """
    _assert_can_manage_queue(profile)
    if (
        profile.role != StaffProfile.Role.HOSPITAL_ADMIN
        or profile.hospital.code != hospital_code
    ):
        raise QueuePermissionError(
            'Only a hospital administrator for this hospital can update OPD queues.',
            reason_code='ROLE_NOT_AUTHORIZED',
        )

    if not isinstance(payload, dict) or not payload:
        raise QueueValidationError(
            'Provide a JSON object with at least one editable field (name, department, or isActive).'
        )

    unexpected_fields = sorted(set(payload.keys()) - ALLOWED_QUEUE_UPDATE_FIELDS)
    if unexpected_fields:
        raise QueueValidationError(
            'Unexpected or protected field(s): ' + ', '.join(unexpected_fields) + '.'
        )

    next_name = None
    has_name_field = 'name' in payload or 'department' in payload
    if has_name_field:
        raw_name = payload.get('name') if 'name' in payload else None
        raw_dept = payload.get('department') if 'department' in payload else None
        if 'name' in payload and (not isinstance(raw_name, str) or not raw_name.strip()):
            raise QueueValidationError('name must be a non-empty string.')
        if 'department' in payload and (not isinstance(raw_dept, str) or not raw_dept.strip()):
            raise QueueValidationError('department must be a non-empty string.')
        if 'name' in payload and 'department' in payload:
            if raw_name.strip() != raw_dept.strip():
                raise QueueValidationError('name and department must match when both are provided.')
            next_name = raw_name.strip()
        else:
            next_name = (raw_name if 'name' in payload else raw_dept).strip()
        if len(next_name) > 120:
            raise QueueValidationError('department name must be 120 characters or fewer.')

    next_is_active = None
    if 'isActive' in payload:
        if not isinstance(payload['isActive'], bool):
            raise QueueValidationError('isActive must be a boolean (true or false).')
        next_is_active = payload['isActive']

    today = timezone.now().date()
    meta = request_meta or {}

    with transaction.atomic():
        queue = _lock_queue_for_staff(queue_id, profile)
        if queue.hospital.code != hospital_code:
            raise QueuePermissionError(
                'You do not have permission to update an OPD queue at another hospital.',
                reason_code='HOSPITAL_SCOPE_DENIED',
                target_hospital=queue.hospital,
            )

        changed_fields = []
        update_fields = []

        if next_name is not None and queue.name != next_name:
            queue.name = next_name
            update_fields.append('name')
            changed_fields.append('name')

        unresolved_count = 0
        if next_is_active is not None and queue.is_active != next_is_active:
            if not next_is_active:
                unresolved_count = OpdToken.objects.filter(
                    queue=queue,
                    service_date=today,
                    status__in=UNRESOLVED_TOKEN_STATUSES,
                ).count()
                if unresolved_count > 0:
                    raise QueueConflictError(
                        f'Cannot deactivate {queue.code}: {unresolved_count} unresolved token(s) remain for today ({today.isoformat()}).'
                    )
            queue.is_active = next_is_active
            update_fields.append('is_active')
            changed_fields.append('isActive')

        if not update_fields:
            return _serialize_queue_with_today_counts(queue, today)

        update_fields.append('updated_at')
        queue.save(update_fields=update_fields)
        record_audit_event(
            action=AuditEvent.Action.OPD_QUEUE_UPDATED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=queue.hospital,
            actor=user,
            profile=profile,
            target_type='OPD_QUEUE',
            target_id=str(queue.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'queueId': str(queue.id),
                'queueCode': queue.code,
                'department': queue.name,
                'isActive': queue.is_active,
                'unresolvedTokenCount': unresolved_count,
                'changedFields': sorted(changed_fields),
            },
        )
        return _serialize_queue_with_today_counts(queue, today)


def list_queue_tokens(queue_id, *, profile, service_date=None):
    """List a queue's tokens for a given service date in deterministic priority order."""
    _assert_can_manage_queue(profile)

    queue = OpdQueue.objects.select_related('hospital').filter(id=queue_id).first()
    if queue is None:
        raise QueueNotFoundError('OPD queue not found.')
    if queue.hospital_id != profile.hospital_id:
        raise QueuePermissionError(
            'You do not have permission to view tokens for another hospital.',
            reason_code='HOSPITAL_SCOPE_DENIED',
            target_hospital=queue.hospital,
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


def issue_opd_token(
    queue_id,
    *,
    patient_reference,
    priority,
    user,
    profile,
    request_meta=None,
):
    """Atomically increment queue sequence and issue a new OPD token."""
    _assert_can_manage_queue(profile)

    cleaned_ref = str(patient_reference or '').strip()
    if not cleaned_ref:
        raise QueueValidationError('patientReference is required.')
    if len(cleaned_ref) > 64:
        raise QueueValidationError('patientReference must be 64 characters or fewer.')

    priority_value = _parse_priority(priority if priority is not None else 'NORMAL')
    service_date = timezone.localdate()
    meta = request_meta or {}

    with transaction.atomic():
        queue = _lock_queue_for_staff(queue_id, profile)
        if not queue.is_active:
            raise QueueConflictError(
                'This OPD queue is inactive and cannot issue new tokens.'
            )

        max_seq = (
            OpdToken.objects.filter(queue=queue, service_date=service_date)
            .aggregate(max_seq=Max('sequence_number'))['max_seq']
        )
        next_seq = (max_seq or 0) + 1
        queue.last_token_seq = next_seq
        queue.save(update_fields=['last_token_seq', 'updated_at'])

        prefix = queue.code.split('-')[0].upper()
        display_number = f'{prefix}-{next_seq:03d}'

        token = OpdToken.objects.create(
            queue=queue,
            service_date=service_date,
            sequence_number=next_seq,
            display_number=display_number,
            patient_reference=cleaned_ref,
            priority=priority_value,
            status=OpdToken.Status.WAITING,
            created_by=user,
            updated_by=user,
        )
        record_audit_event(
            action=AuditEvent.Action.OPD_TOKEN_ISSUED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=queue.hospital,
            actor=user,
            profile=profile,
            target_type='OPD_TOKEN',
            target_id=str(token.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'queueCode': queue.code,
                'displayNumber': token.display_number,
                'toStatus': token.status,
                'toPriority': OpdToken.Priority(token.priority).name,
            },
        )
        return _serialize_staff_token(token)


def call_next_opd_token(queue_id, *, user, profile, now=None, request_meta=None):
    """Atomically call the highest-priority WAITING token for today."""
    _assert_can_manage_queue(profile)
    current_time = now or timezone.now()
    today = timezone.localdate()
    meta = request_meta or {}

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

        from_status = token.status
        token.status = OpdToken.Status.CALLED
        token.called_at = current_time
        token.updated_by = user
        token.save(update_fields=['status', 'called_at', 'updated_by', 'updated_at'])
        record_audit_event(
            action=AuditEvent.Action.OPD_TOKEN_CALLED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=queue.hospital,
            actor=user,
            profile=profile,
            target_type='OPD_TOKEN',
            target_id=str(token.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'queueCode': queue.code,
                'displayNumber': token.display_number,
                'fromStatus': from_status,
                'toStatus': token.status,
                'toPriority': OpdToken.Priority(token.priority).name,
            },
        )
        return _serialize_staff_token(token)


def update_opd_token(
    token_id,
    *,
    status=None,
    priority=None,
    user,
    profile,
    now=None,
    request_meta=None,
):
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
    meta = request_meta or {}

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
                'Only a doctor or hospital administrator can start or complete consultations.',
                reason_code='ROLE_NOT_AUTHORIZED',
                target_hospital=queue.hospital,
            )

        from_status = token.status
        from_priority = OpdToken.Priority(token.priority).name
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
        record_audit_event(
            action=AuditEvent.Action.OPD_TOKEN_UPDATED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=queue.hospital,
            actor=user,
            profile=profile,
            target_type='OPD_TOKEN',
            target_id=str(token.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'queueCode': queue.code,
                'displayNumber': token.display_number,
                'fromStatus': from_status,
                'toStatus': token.status,
                'fromPriority': from_priority,
                'toPriority': OpdToken.Priority(token.priority).name,
                'missedCallCount': token.missed_call_count,
            },
        )
        return _serialize_staff_token(token)


def generate_invitation_code() -> str:
    """Generate a cryptographically random URL-safe invitation code."""
    return secrets.token_urlsafe(32)


def hash_invitation_code(raw_code: str) -> str:
    """Return the lowercase SHA-256 hex digest of an invitation code."""
    normalized = str(raw_code or '').strip()
    return hashlib.sha256(normalized.encode('utf-8')).hexdigest()


def mask_email(email: str) -> str:
    """Mask an email address for safe admin listing (e.g., n***@caregrid.demo)."""
    normalized = str(email or '').strip().lower()
    if '@' not in normalized:
        return ''
    local, domain = normalized.split('@', 1)
    if not local or not domain:
        return ''
    return f'{local[0]}***@{domain}'


def _compute_invitation_status(invitation: StaffInvitation, now=None) -> str:
    current_time = now or timezone.now()
    if invitation.used_at is not None:
        return 'USED'
    if invitation.revoked_at is not None:
        return 'REVOKED'
    if invitation.expires_at <= current_time:
        return 'EXPIRED'
    return 'ACTIVE'


def _serialize_staff_invitation(invitation: StaffInvitation, now=None) -> dict:
    return {
        'id': str(invitation.id),
        'codePrefix': invitation.code_prefix,
        'role': invitation.role,
        'maskedRecipient': mask_email(invitation.intended_email),
        'status': _compute_invitation_status(invitation, now=now),
        'expiresAt': invitation.expires_at.isoformat(),
        'createdAt': invitation.created_at.isoformat(),
        'revokedAt': invitation.revoked_at.isoformat() if invitation.revoked_at else None,
        'usedAt': invitation.used_at.isoformat() if invitation.used_at else None,
    }


def create_staff_invitation(
    hospital,
    role,
    intended_email,
    expires_hours=48,
    actor=None,
    allow_hospital_admin=False,
    *,
    profile=None,
    request_meta=None,
    now=None,
):
    """Create a hospital-scoped StaffInvitation storing only its SHA-256 digest.

    Returns (invitation, raw_code). The plaintext code is never persisted or logged.
    """
    if hospital is None:
        raise InvitationNotFoundError('Hospital not found.')
    if not hospital.is_active:
        raise InvitationValidationError(
            'Cannot create invitations for an inactive hospital.'
        )

    normalized_role = str(role or '').strip().upper()
    if not normalized_role:
        raise InvitationValidationError('role is required.')

    if not allow_hospital_admin and normalized_role == StaffInvitation.Role.HOSPITAL_ADMIN:
        raise InvitationPermissionError(
            'Hospital administrator invitations cannot be created via the hospital API.',
            reason_code='ROLE_NOT_AUTHORIZED',
            target_hospital=hospital,
        )
    if normalized_role == StaffProfile.Role.CITY_AUTHORITY:
        raise InvitationPermissionError(
            'CITY_AUTHORITY invitations are not supported.',
            reason_code='ROLE_NOT_AUTHORIZED',
            target_hospital=hospital,
        )

    allowed_roles = (
        OPERATOR_INVITATION_ROLES if allow_hospital_admin else HOSPITAL_API_INVITATION_ROLES
    )
    if normalized_role not in allowed_roles:
        raise InvitationValidationError('Invalid invitation role.')

    normalized_email = str(intended_email or '').strip().lower()
    if not normalized_email:
        raise InvitationValidationError('intendedEmail is required.')
    try:
        validate_email(normalized_email)
    except DjangoValidationError as exc:
        raise InvitationValidationError('Enter a valid intendedEmail address.') from exc

    if isinstance(expires_hours, bool) or not isinstance(expires_hours, int):
        raise InvitationValidationError(
            f'expiresHours must be an integer between {MIN_INVITATION_EXPIRES_HOURS} '
            f'and {MAX_INVITATION_EXPIRES_HOURS}.'
        )
    if expires_hours < MIN_INVITATION_EXPIRES_HOURS or expires_hours > MAX_INVITATION_EXPIRES_HOURS:
        raise InvitationValidationError(
            f'expiresHours must be between {MIN_INVITATION_EXPIRES_HOURS} '
            f'and {MAX_INVITATION_EXPIRES_HOURS}.'
        )

    current_time = now or timezone.now()
    expires_at = current_time + timedelta(hours=expires_hours)
    raw_code = generate_invitation_code()
    code_digest = hash_invitation_code(raw_code)
    code_prefix = raw_code[:INVITATION_PREFIX_LENGTH]
    meta = request_meta or {}
    actor_role = (
        profile.role
        if profile is not None
        else ('CLI_OPERATOR' if actor is None else 'OPERATOR')
    )
    actor_username = (
        getattr(actor, 'username', '')
        if actor is not None
        else 'cli_operator'
    )

    with transaction.atomic():
        invitation = StaffInvitation.objects.create(
            hospital=hospital,
            role=normalized_role,
            intended_email=normalized_email,
            code_digest=code_digest,
            code_prefix=code_prefix,
            created_by=actor if (actor is not None and getattr(actor, 'is_authenticated', False)) else None,
            expires_at=expires_at,
        )
        # Never log raw invitation code, SHA-256 digest, or raw intended_email.
        record_audit_event(
            action=AuditEvent.Action.STAFF_INVITATION_CREATED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=hospital,
            actor=actor,
            profile=profile,
            actor_username=actor_username,
            actor_role=actor_role,
            target_type='STAFF_INVITATION',
            target_id=str(invitation.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'invitationId': str(invitation.id),
                'codePrefix': invitation.code_prefix,
                'role': invitation.role,
                'hospitalCode': hospital.code,
                'expiresAt': invitation.expires_at.isoformat(),
            },
        )
    return invitation, raw_code


def list_hospital_invitations(hospital, *, now=None) -> dict:
    """Return safe invitation metadata scoped strictly to one hospital."""
    current_time = now or timezone.now()
    invitations = (
        StaffInvitation.objects.filter(hospital=hospital)
        .order_by('-created_at', '-id')
    )
    return {
        'hospitalCode': hospital.code,
        'invitations': [
            _serialize_staff_invitation(item, now=current_time)
            for item in invitations
        ],
    }


def revoke_staff_invitation(
    hospital,
    invitation_id,
    actor,
    *,
    profile=None,
    request_meta=None,
    now=None,
) -> dict:
    """Atomically revoke an active invitation belonging to the given hospital."""
    current_time = now or timezone.now()
    meta = request_meta or {}

    with transaction.atomic():
        invitation = (
            StaffInvitation.objects.select_for_update()
            .filter(id=invitation_id, hospital=hospital)
            .first()
        )
        if invitation is None:
            raise InvitationNotFoundError('Staff invitation not found.')
        if invitation.used_at is not None:
            raise InvitationConflictError(
                'This invitation has already been used and cannot be revoked.'
            )
        if invitation.revoked_at is not None:
            raise InvitationConflictError(
                'This invitation has already been revoked.'
            )

        invitation.revoked_at = current_time
        invitation.revoked_by = (
            actor if (actor is not None and getattr(actor, 'is_authenticated', False)) else None
        )
        invitation.save(update_fields=['revoked_at', 'revoked_by'])

        record_audit_event(
            action=AuditEvent.Action.STAFF_INVITATION_REVOKED,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=hospital,
            actor=actor,
            profile=profile,
            target_type='STAFF_INVITATION',
            target_id=str(invitation.id),
            request_path=meta.get('request_path', ''),
            source_ip=meta.get('source_ip'),
            metadata={
                'invitationId': str(invitation.id),
                'codePrefix': invitation.code_prefix,
                'role': invitation.role,
                'hospitalCode': hospital.code,
                'expiresAt': invitation.expires_at.isoformat(),
            },
        )
        return _serialize_staff_invitation(invitation, now=current_time)


def _hash_email_verification_code(invitation_id, verification_code: str) -> str:
    """Compute a domain-separated SHA-256 digest bound to one StaffInvitation."""
    cleaned = str(verification_code or '').strip()
    return hash_invitation_code(f'verify:{invitation_id}:{cleaned}')


def _is_invitation_redeemable(invitation, normalized_email: str, current_time) -> bool:
    if invitation is None:
        return False
    if not invitation.hospital.is_active:
        return False
    if invitation.used_at is not None or invitation.revoked_at is not None:
        return False
    if invitation.expires_at <= current_time:
        return False
    return hmac.compare_digest(normalized_email, invitation.intended_email.lower())


def request_invitation_email_verification(
    raw_code,
    email,
    *,
    now=None,
) -> dict:
    """Issue a 6-digit email ownership code and send it via Django's configured mailer."""
    cleaned_code = str(raw_code or '').strip()
    normalized_email = str(email or '').strip().lower()
    if not cleaned_code or not normalized_email:
        raise InvitationValidationError(GENERIC_INVITATION_ERROR)

    current_time = now or timezone.now()
    code_digest = hash_invitation_code(cleaned_code)
    recipient = None
    verification_code = None

    with transaction.atomic():
        invitation = (
            StaffInvitation.objects.select_for_update(of=('self',))
            .select_related('hospital')
            .filter(code_digest=code_digest)
            .first()
        )
        if not _is_invitation_redeemable(invitation, normalized_email, current_time):
            raise InvitationValidationError(GENERIC_INVITATION_ERROR)

        verification_code = f'{secrets.randbelow(1_000_000):06d}'
        invitation.email_verification_digest = _hash_email_verification_code(
            invitation.id,
            verification_code,
        )
        invitation.email_verification_expires_at = current_time + timedelta(
            minutes=EMAIL_VERIFICATION_TTL_MINUTES
        )
        invitation.email_verification_attempts = 0
        invitation.save(
            update_fields=[
                'email_verification_digest',
                'email_verification_expires_at',
                'email_verification_attempts',
            ]
        )
        recipient = invitation.intended_email

    # Sent after transaction commit so emails are only delivered for persisted challenges.
    send_mail(
        subject='CareGrid Staff Invitation Verification Code (Demo)',
        message=(
            'Your fictional CareGrid demonstration verification code is: '
            f'{verification_code}\n\n'
            f'This code expires in {EMAIL_VERIFICATION_TTL_MINUTES} minutes. '
            'If you did not request this code, you can ignore this message.'
        ),
        from_email=settings.DEFAULT_FROM_EMAIL,
        recipient_list=[recipient],
        fail_silently=False,
    )

    return {
        'message': (
            'A 6-digit verification code has been sent to the invited email address.'
        ),
        'expiresInMinutes': EMAIL_VERIFICATION_TTL_MINUTES,
    }


def redeem_staff_invitation(
    raw_code,
    email,
    verification_code,
    username,
    password,
    *,
    request_meta=None,
    now=None,
) -> dict:
    """Atomically verify email ownership and redeem a single-use StaffInvitation."""
    cleaned_code = str(raw_code or '').strip()
    normalized_email = str(email or '').strip().lower()
    cleaned_vcode = str(verification_code or '').strip()
    if not cleaned_code or not normalized_email or not cleaned_vcode:
        raise InvitationValidationError(GENERIC_INVITATION_ERROR)

    if not isinstance(username, str) or not username.strip():
        raise InvitationValidationError('username is required.')
    cleaned_username = username.strip()
    if len(cleaned_username) > 150:
        raise InvitationValidationError('username must be 150 characters or fewer.')

    if not isinstance(password, str) or not password:
        raise InvitationValidationError('password is required.')

    current_time = now or timezone.now()
    code_digest = hash_invitation_code(cleaned_code)
    meta = request_meta or {}
    user_model = get_user_model()
    deferred_error = None
    result_payload = None

    with transaction.atomic():
        invitation = (
            StaffInvitation.objects.select_for_update(of=('self',))
            .select_related('hospital')
            .filter(code_digest=code_digest)
            .first()
        )
        if not _is_invitation_redeemable(invitation, normalized_email, current_time):
            raise InvitationValidationError(GENERIC_INVITATION_ERROR)

        if (
            not invitation.email_verification_digest
            or invitation.email_verification_expires_at is None
            or invitation.email_verification_expires_at <= current_time
            or invitation.email_verification_attempts >= MAX_EMAIL_VERIFICATION_ATTEMPTS
        ):
            raise InvitationValidationError(GENERIC_INVITATION_ERROR)

        expected_digest = _hash_email_verification_code(invitation.id, cleaned_vcode)
        if not hmac.compare_digest(expected_digest, invitation.email_verification_digest):
            invitation.email_verification_attempts += 1
            invitation.save(update_fields=['email_verification_attempts'])
            # Exit atomic() cleanly so the incremented attempt count commits.
            deferred_error = InvitationValidationError(GENERIC_INVITATION_ERROR)
        else:
            candidate = user_model(
                username=cleaned_username,
                email=invitation.intended_email,
            )
            try:
                validate_password(password, user=candidate)
            except DjangoValidationError as exc:
                raise InvitationValidationError(' '.join(exc.messages)) from exc

            # Anti-promotion & collision check across ALL users (including inactive & PUBLIC_USER).
            if user_model.objects.filter(username__iexact=cleaned_username).exists():
                raise InvitationConflictError(
                    'An account with this username already exists.'
                )
            if user_model.objects.filter(email__iexact=invitation.intended_email).exists():
                raise InvitationConflictError(
                    'An account with this email address already exists.'
                )

            try:
                user = user_model.objects.create_user(
                    username=cleaned_username,
                    email=invitation.intended_email,
                    password=password,
                    is_staff=False,
                    is_superuser=False,
                )
            except IntegrityError as exc:
                raise InvitationConflictError(
                    'An account with this username or email already exists.'
                ) from exc

            StaffProfile.objects.create(
                user=user,
                hospital=invitation.hospital,
                role=invitation.role,
            )

            invitation.used_at = current_time
            invitation.used_by = user
            invitation.email_verification_digest = ''
            invitation.email_verification_expires_at = None
            invitation.save(
                update_fields=[
                    'used_at',
                    'used_by',
                    'email_verification_digest',
                    'email_verification_expires_at',
                ]
            )

            # Never log raw invitation code, verification code, full digests, or raw email.
            record_audit_event(
                action=AuditEvent.Action.STAFF_INVITATION_REDEEMED,
                outcome=AuditEvent.Outcome.SUCCESS,
                hospital=invitation.hospital,
                actor=user,
                actor_username=user.username,
                actor_role=invitation.role,
                target_type='STAFF_INVITATION',
                target_id=str(invitation.id),
                request_path=meta.get('request_path', ''),
                source_ip=meta.get('source_ip'),
                metadata={
                    'invitationId': str(invitation.id),
                    'codePrefix': invitation.code_prefix,
                    'role': invitation.role,
                    'hospitalCode': invitation.hospital.code,
                    'expiresAt': invitation.expires_at.isoformat(),
                },
            )
            result_payload = {
                'username': user.username,
                'role': invitation.role,
                'hospitalCode': invitation.hospital.code,
                'hospitalName': _practice_label(invitation.hospital.name),
            }

    if deferred_error is not None:
        raise deferred_error
    return result_payload
