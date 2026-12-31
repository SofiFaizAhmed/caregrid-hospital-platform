import re
import uuid

from django.conf import settings
from django.db import DatabaseError, connection, transaction
from django.db.models import Count, Q
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.parsers import JSONParser
from rest_framework.permissions import AllowAny, BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from .cities import CityAmbiguousError
from .models import AuditEvent, Bed, Hospital, StaffProfile, Ward
from .reporting import CONFIRMATION, add_city_reports
from .portfolio import active_sites, practice_enabled
from .permissions import (
    CanAllocateBeds,
    CanManageHospitalBeds,
    CanManageHospitalQueue,
    CanManagePublicVisibility,
    CanMarkBedReady,
    HasHospitalScope,
    IsHospitalAdminForHospital,
    get_staff_profile,
)
from .serializers import (
    CareGridTokenObtainPairSerializer,
    CareGridTokenRefreshSerializer,
)
from .services import (
    ALLOWED_INVITATION_CREATE_FIELDS,
    ALLOWED_INVITE_REDEEM_FIELDS,
    ALLOWED_INVITE_VERIFY_FIELDS,
    AccessProfileError,
    AuditValidationError,
    BadRequestError,
    BedConflictError,
    BedNotFoundError,
    BedPermissionError,
    InvitationConflictError,
    InvitationNotFoundError,
    InvitationPermissionError,
    InvitationValidationError,
    QueueConflictError,
    QueueNotFoundError,
    QueuePermissionError,
    QueueValidationError,
    SignupConflictError,
    SignupValidationError,
    TokenNotFoundError,
    _serialize_staff_invitation,
    add_beds_to_ward,
    admit_patient,
    call_next_opd_token,
    create_opd_queue,
    create_staff_invitation,
    discharge_bed,
    extract_client_ip,
    format_utc_iso,
    get_city_availability_payload,
    get_hospital_beds_payload,
    get_hospital_profile,
    get_public_cities_payload,
    get_public_token_status,
    hold_bed,
    issue_opd_token,
    list_hospital_audit_events,
    list_hospital_invitations,
    list_hospital_opd_queues,
    list_queue_tokens,
    mark_bed_ready,
    record_audit_event,
    record_security_audit_event,
    redeem_staff_invitation,
    release_bed_hold,
    request_invitation_email_verification,
    resolve_user_access_profile,
    revoke_staff_invitation,
    set_hospital_public_visibility,
    signup_public_user,
    update_hospital_profile,
    update_opd_queue,
    update_opd_token,
)

ALLOWED_SIGNUP_FIELDS = frozenset({'username', 'password', 'passwordConfirm', 'city'})
ALLOWED_TOKEN_LOOKUP_FIELDS = frozenset({'trackingCode'})
TRACKING_CODE_FORMAT_RE = re.compile(r'^CG-[A-Z0-9]{4}-[A-Z0-9]{4}$')


class PublicTokenLookupThrottle(AnonRateThrottle):
    scope = 'public_token_lookup'


class SignupRateThrottle(AnonRateThrottle):
    scope = 'public_signup'


class AuthLoginRateThrottle(AnonRateThrottle):
    scope = 'auth_login'


class AuthRefreshRateThrottle(AnonRateThrottle):
    scope = 'auth_refresh'


class InviteVerifyEmailRateThrottle(AnonRateThrottle):
    scope = 'invite_verify_email'


class InviteRedeemRateThrottle(AnonRateThrottle):
    scope = 'invite_redeem'


def _request_meta(request):
    return {
        'request_path': request.path,
        'source_ip': extract_client_ip(request),
    }


def _log_service_access_denied(request, profile, exc, *, target_type='', target_id=''):
    record_security_audit_event(
        action=AuditEvent.Action.ACCESS_DENIED,
        outcome=AuditEvent.Outcome.DENIED,
        hospital=getattr(exc, 'target_hospital', None) or (profile.hospital if profile else None),
        actor=request.user if (request.user and request.user.is_authenticated) else None,
        profile=profile,
        reason_code=getattr(exc, 'reason_code', 'FORBIDDEN'),
        target_type=target_type,
        target_id=str(target_id or ''),
        request_path=request.path,
        source_ip=extract_client_ip(request),
    )


@method_decorator(never_cache, name='dispatch')
class CareGridTokenObtainPairView(TokenObtainPairView):
    """Public login endpoint returning access and refresh JWTs with RBAC claims."""

    permission_classes = [AllowAny]
    serializer_class = CareGridTokenObtainPairSerializer
    throttle_classes = [AuthLoginRateThrottle]

    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        try:
            serializer.is_valid(raise_exception=True)
        except AuthenticationFailed:
            raw_username = ''
            if hasattr(request.data, 'get'):
                raw_username = str(request.data.get('username') or '').strip()[:150]
            record_security_audit_event(
                action=AuditEvent.Action.LOGIN_FAILED,
                outcome=AuditEvent.Outcome.FAILED,
                actor=None,
                actor_username=raw_username,
                actor_role='ANONYMOUS',
                reason_code='INVALID_CREDENTIALS',
                request_path=request.path,
                source_ip=extract_client_ip(request),
            )
            raise
        except AccessProfileError as exc:
            user = getattr(serializer, 'user', None)
            record_security_audit_event(
                action=AuditEvent.Action.LOGIN_FAILED,
                outcome=AuditEvent.Outcome.DENIED,
                actor=user,
                actor_username=getattr(user, 'username', ''),
                actor_role='UNKNOWN',
                reason_code=exc.reason_code,
                request_path=request.path,
                source_ip=extract_client_ip(request),
            )
            return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)

        user = serializer.user
        resolved = serializer.resolved_profile
        record_security_audit_event(
            action=AuditEvent.Action.LOGIN_SUCCESS,
            outcome=AuditEvent.Outcome.SUCCESS,
            hospital=resolved.hospital,
            actor=user,
            profile=resolved.staff_profile,
            actor_role=resolved.role,
            target_type='USER',
            target_id=str(user.id),
            request_path=request.path,
            source_ip=extract_client_ip(request),
        )
        return Response(serializer.validated_data, status=status.HTTP_200_OK)


@method_decorator(never_cache, name='dispatch')
class CareGridTokenRefreshView(TokenRefreshView):
    """Fail-closed JWT refresh endpoint enforcing active user and single valid profile."""

    permission_classes = [AllowAny]
    serializer_class = CareGridTokenRefreshSerializer
    throttle_classes = [AuthRefreshRateThrottle]

    def post(self, request, *args, **kwargs):
        try:
            return super().post(request, *args, **kwargs)
        except AccessProfileError as exc:
            record_security_audit_event(
                action=AuditEvent.Action.ACCESS_DENIED,
                outcome=AuditEvent.Outcome.DENIED,
                actor=None,
                actor_role='UNKNOWN',
                reason_code=exc.reason_code,
                request_path=request.path,
                source_ip=extract_client_ip(request),
            )
            return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)


@api_view(['POST'])
@permission_classes([AllowAny])
@throttle_classes([SignupRateThrottle])
def signup_view(request):
    """Public self-registration creating only a non-staff PublicUserProfile."""
    if not isinstance(request.data, dict):
        return Response(
            {'detail': 'Request body must be a JSON object.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    unexpected_fields = sorted(set(request.data.keys()) - ALLOWED_SIGNUP_FIELDS)
    if unexpected_fields:
        return Response(
            {
                'detail': (
                    'Unexpected or unauthorized field(s): '
                    + ', '.join(unexpected_fields)
                    + '.'
                )
            },
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        payload = signup_public_user(
            username=request.data.get('username'),
            password=request.data.get('password'),
            password_confirm=request.data.get('passwordConfirm'),
            city=request.data.get('city'),
            request_meta=_request_meta(request),
        )
    except CityAmbiguousError as exc:
        return Response(exc.to_payload(), status=status.HTTP_400_BAD_REQUEST)
    except SignupValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except SignupConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(payload, status=status.HTTP_201_CREATED)


@api_view(['GET'])
@permission_classes([AllowAny])
def healthz(request):
    """Lightweight readiness probe verifying Django and PostgreSQL connectivity."""
    try:
        with connection.cursor() as cursor:
            cursor.execute('SELECT 1')
            cursor.fetchone()
    except DatabaseError:
        return Response(
            {
                'status': 'error',
                'service': 'hospital-core',
                'database': 'unreachable',
            },
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    return Response(
        {
            'status': 'ok',
            'service': 'hospital-core',
            'database': 'connected',
        },
        status=status.HTTP_200_OK,
    )


@api_view(['GET'])
@permission_classes([AllowAny])
def public_cities(request):
    """Public read endpoint returning sorted, deduplicated active cities and cityOptions."""
    return Response(get_public_cities_payload(), status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([AllowAny])
def city_availability(request):
    """Public read endpoint returning aggregate bed availability across active hospitals."""
    raw_city = request.query_params.get('city')
    raw_city_id = request.query_params.get('cityId')
    try:
        payload = get_city_availability_payload(city=raw_city, city_id=raw_city_id)
    except CityAmbiguousError as exc:
        return Response(exc.to_payload(), status=status.HTTP_400_BAD_REQUEST)
    return Response(payload, status=status.HTTP_200_OK)


class PublicTokenLookupView(APIView):
    """Public zero-PII OPD token lookup via POST JSON body (keeps codes out of URLs)."""

    permission_classes = [AllowAny]
    parser_classes = [JSONParser]
    throttle_classes = [PublicTokenLookupThrottle]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        response['Pragma'] = 'no-cache'
        return response

    def post(self, request):
        if not isinstance(request.data, dict):
            return Response(
                {'detail': 'Request body must be a JSON object.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        unexpected_fields = sorted(
            set(request.data.keys()) - ALLOWED_TOKEN_LOOKUP_FIELDS
        )
        if unexpected_fields:
            return Response(
                {
                    'detail': (
                        'Unexpected field(s): '
                        + ', '.join(unexpected_fields)
                        + '.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_code = request.data.get('trackingCode')
        if not isinstance(raw_code, str):
            return Response(
                {'detail': 'trackingCode must be a string.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        normalized_code = raw_code.strip().upper()
        if not TRACKING_CODE_FORMAT_RE.match(normalized_code):
            return Response(
                {'detail': 'trackingCode must match the format CG-XXXX-XXXX.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            payload = get_public_token_status(normalized_code)
        except TokenNotFoundError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)

        return Response(payload, status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
@never_cache
def auth_me(request):
    """Return the authenticated user's resolved role and hospital or city scope."""
    try:
        resolved = resolve_user_access_profile(request.user)
    except AccessProfileError as exc:
        record_security_audit_event(
            action=AuditEvent.Action.ACCESS_DENIED,
            outcome=AuditEvent.Outcome.DENIED,
            actor=request.user if (request.user and request.user.is_authenticated) else None,
            actor_role='UNKNOWN',
            reason_code=exc.reason_code,
            target_type='ENDPOINT',
            target_id='auth-me',
            request_path=request.path,
            source_ip=extract_client_ip(request),
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)

    if resolved.account_type == 'PUBLIC':
        return Response(
            {
                'username': request.user.username,
                'role': 'PUBLIC_USER',
                'hospitalCode': None,
                'savedCity': resolved.saved_city,
            },
            status=status.HTTP_200_OK,
        )

    return Response(
        {
            'username': request.user.username,
            'role': resolved.role,
            **({'managedCityId': resolved.staff_profile.managed_city_id}
               if resolved.staff_profile.managed_city_id else {}),
            'hospitalCode': (
                resolved.hospital.code if resolved.hospital is not None else None
            ),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['GET'])
@permission_classes([IsAuthenticated, HasHospitalScope])
def hospital_beds(request, hospital_code):
    """Protected multi-tenant endpoint listing individual beds for one hospital."""
    try:
        payload = get_hospital_beds_payload(hospital_code)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)

    return Response(payload, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanAllocateBeds])
def add_ward_beds_view(request, hospital_code, ward_id):
    """Scoped capacity endpoint to preview or idempotently add PENDING_CHECK beds to a ward."""
    if not isinstance(request.data, dict):
        return Response(
            {'detail': 'Request body must be a JSON object.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    profile = get_staff_profile(request.user)
    raw_dry_run = request.data.get('dryRun', False)
    try:
        payload, created = add_beds_to_ward(
            hospital_code,
            ward_id,
            raw_quantity=request.data.get('quantity'),
            raw_dry_run=raw_dry_run,
            idempotency_key=request.headers.get('Idempotency-Key', ''),
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='WARD', target_id=ward_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        payload,
        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, HasHospitalScope, CanManagePublicVisibility])
def hospital_public_visibility_view(request, hospital_code):
    """Pause or resume a hospital's public bed availability feed."""
    if 'paused' not in request.data or not isinstance(request.data.get('paused'), bool):
        return Response(
            {'detail': 'paused must be a boolean (true or false).'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    profile = get_staff_profile(request.user)
    try:
        hospital = set_hospital_public_visibility(
            hospital_code,
            paused=request.data.get('paused'),
            reason=request.data.get('reason', ''),
            user=request.user,
            profile=profile,
            request_path=request.path,
            source_ip=extract_client_ip(request),
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='HOSPITAL', target_id=hospital_code
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)

    return Response(
        {
            'hospitalCode': hospital.code,
            'publicStatusPaused': hospital.public_status_paused,
            'publicPauseReason': hospital.public_pause_reason,
            'publicPausedAt': format_utc_iso(hospital.public_paused_at),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def hold_bed_view(request, bed_id):
    """Atomically place a 15-minute hold on an available or expired-hold bed."""
    profile = get_staff_profile(request.user)
    try:
        bed = hold_bed(
            bed_id=bed_id,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='BED', target_id=bed_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': request.user.username,
            'holdExpiresAt': format_utc_iso(bed.hold_expires_at),
            'version': bed.version,
            'updatedAt': format_utc_iso(bed.updated_at),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def release_bed_hold_view(request, bed_id):
    """Release a HELD bed back to AVAILABLE (owner, admin, or expired hold)."""
    profile = get_staff_profile(request.user)
    try:
        bed = release_bed_hold(
            bed_id=bed_id,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='BED', target_id=bed_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': None,
            'holdExpiresAt': None,
            'version': bed.version,
            'updatedAt': format_utc_iso(bed.updated_at),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def discharge_bed_view(request, bed_id):
    """Move an OCCUPIED bed to CLEANING when version and admission preconditions match."""
    profile = get_staff_profile(request.user)
    try:
        bed, discharged_ids = discharge_bed(
            bed_id=bed_id,
            user=request.user,
            profile=profile,
            expected_bed_version=request.data.get('expectedBedVersion'),
            admission_id=request.data.get('admissionId'),
            no_active_admission_confirmed=request.data.get(
                'noActiveAdmissionConfirmed', False
            ),
            request_meta=_request_meta(request),
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='BED', target_id=bed_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': None,
            'holdExpiresAt': None,
            'version': bed.version,
            'updatedAt': format_utc_iso(bed.updated_at),
            'dischargedAdmissionIds': discharged_ids,
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanMarkBedReady])
def mark_bed_ready_view(request, bed_id):
    """Move a CLEANING bed back to AVAILABLE after explicit readiness attestation."""
    profile = get_staff_profile(request.user)
    try:
        bed = mark_bed_ready(
            bed_id=bed_id,
            cleaning_confirmed=request.data.get('cleaningConfirmed'),
            staff_and_equipment_ready=request.data.get('staffAndEquipmentReady'),
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='BED', target_id=bed_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': None,
            'holdExpiresAt': None,
            'version': bed.version,
            'updatedAt': format_utc_iso(bed.updated_at),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def create_admission_view(request):
    """Idempotently create a patient admission and mark the bed OCCUPIED."""
    idempotency_key = request.headers.get('Idempotency-Key', '').strip()
    if not idempotency_key:
        return Response(
            {'detail': 'Idempotency-Key header is required.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    raw_bed_id = request.data.get('bedId')
    if not raw_bed_id:
        return Response(
            {'detail': 'bedId is required.'},
            status=status.HTTP_400_BAD_REQUEST,
        )
    try:
        bed_uuid = uuid.UUID(str(raw_bed_id))
    except (ValueError, TypeError):
        return Response(
            {'detail': 'bedId must be a valid UUID.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    patient_reference = request.data.get('patientReference', '')
    profile = get_staff_profile(request.user)

    try:
        admission, created = admit_patient(
            bed_id=bed_uuid,
            patient_reference=patient_reference,
            idempotency_key=idempotency_key,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='BED', target_id=bed_uuid
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except BedConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(
        {
            'id': str(admission.id),
            'hospitalCode': admission.hospital.code,
            'bedId': str(admission.bed_id),
            'bedNumber': admission.bed.bed_number,
            'patientReference': admission.patient_reference,
            'status': admission.status,
            'idempotencyKey': admission.idempotency_key,
            'admittedBy': admission.admitted_by.username,
            'admittedAt': format_utc_iso(admission.admitted_at),
            'dischargedAt': format_utc_iso(admission.discharged_at),
            'bedVersion': admission.bed.version,
            'bedUpdatedAt': format_utc_iso(admission.bed.updated_at),
        },
        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
    )


@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, HasHospitalScope, CanManageHospitalQueue])
def hospital_opd_queues(request, hospital_code):
    """List OPD queues for a hospital or create one (HOSPITAL_ADMIN only)."""
    if request.method == 'GET':
        try:
            payload = list_hospital_opd_queues(hospital_code)
        except QueueNotFoundError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
        return Response(payload, status=status.HTTP_200_OK)

    profile = get_staff_profile(request.user)
    try:
        queue_payload = create_opd_queue(
            hospital_code,
            code=request.data.get('code'),
            name=request.data.get('name'),
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='HOSPITAL', target_id=hospital_code
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(queue_payload, status=status.HTTP_201_CREATED)


@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, CanManageHospitalQueue])
def queue_tokens_view(request, queue_id):
    """List tokens for a queue or issue a new sequential OPD token."""
    profile = get_staff_profile(request.user)

    if request.method == 'GET':
        service_date = request.query_params.get('serviceDate')
        try:
            payload = list_queue_tokens(
                queue_id,
                profile=profile,
                service_date=service_date,
            )
        except QueueValidationError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except QueueNotFoundError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
        except QueuePermissionError as exc:
            _log_service_access_denied(
                request, profile, exc, target_type='OPD_QUEUE', target_id=queue_id
            )
            return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
        return Response(payload, status=status.HTTP_200_OK)

    try:
        token_payload = issue_opd_token(
            queue_id,
            patient_reference=request.data.get('patientReference'),
            priority=request.data.get('priority'),
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='OPD_QUEUE', target_id=queue_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(token_payload, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalQueue])
def call_next_token_view(request, queue_id):
    """Atomically call the highest-priority WAITING token for today."""
    profile = get_staff_profile(request.user)
    try:
        token_payload = call_next_opd_token(
            queue_id,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='OPD_QUEUE', target_id=queue_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(token_payload, status=status.HTTP_200_OK)


@api_view(['PATCH'])
@permission_classes([IsAuthenticated, CanManageHospitalQueue])
def update_opd_token_view(request, token_id):
    """Atomically update an OPD token's status and/or priority."""
    profile = get_staff_profile(request.user)
    raw_status = request.data.get('status') if 'status' in request.data else None
    raw_priority = request.data.get('priority') if 'priority' in request.data else None

    try:
        token_payload = update_opd_token(
            token_id,
            status=raw_status,
            priority=raw_priority,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='OPD_TOKEN', target_id=token_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(token_payload, status=status.HTTP_200_OK)


@api_view(['GET', 'PATCH'])
@permission_classes([IsAuthenticated, HasHospitalScope, IsHospitalAdminForHospital])
def hospital_profile_view(request, hospital_code):
    """Read or update allowlisted profile fields for a hospital (HOSPITAL_ADMIN only)."""
    if request.method == 'GET':
        try:
            payload = get_hospital_profile(hospital_code)
        except BedNotFoundError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
        return Response(payload, status=status.HTTP_200_OK)

    profile = get_staff_profile(request.user)
    try:
        payload = update_hospital_profile(
            hospital_code,
            payload=request.data,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except CityAmbiguousError as exc:
        return Response(exc.to_payload(), status=status.HTTP_400_BAD_REQUEST)
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='HOSPITAL', target_id=hospital_code
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)

    return Response(payload, status=status.HTTP_200_OK)


@api_view(['PATCH'])
@permission_classes([IsAuthenticated, HasHospitalScope, IsHospitalAdminForHospital])
def update_opd_queue_view(request, hospital_code, queue_id):
    """Rename or safely activate/deactivate an OPD queue (HOSPITAL_ADMIN only)."""
    profile = get_staff_profile(request.user)
    try:
        queue_payload = update_opd_queue(
            hospital_code,
            queue_id,
            payload=request.data,
            user=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='OPD_QUEUE', target_id=queue_id
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(queue_payload, status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([IsAuthenticated, HasHospitalScope, IsHospitalAdminForHospital])
def hospital_audit_events(request, hospital_code):
    """Read-only hospital-scoped AuditEvent trail (HOSPITAL_ADMIN of that hospital only)."""
    try:
        payload = list_hospital_audit_events(
            hospital_code,
            action=request.query_params.get('action'),
            outcome=request.query_params.get('outcome'),
            limit=request.query_params.get('limit'),
        )
    except AuditValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response(payload, status=status.HTTP_200_OK)


class StaffInvitationsEnabled(BasePermission):
    message = 'Staff invitations are disabled.'

    def has_permission(self, request, view):
        return settings.CAREGRID_ENABLE_STAFF_INVITATIONS


@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, HasHospitalScope, IsHospitalAdminForHospital, StaffInvitationsEnabled])
def hospital_invitations_view(request, hospital_code):
    """List or create hospital-scoped staff invitations (HOSPITAL_ADMIN only)."""
    hospital = Hospital.objects.filter(code=hospital_code).first()
    if hospital is None:
        return Response({'detail': 'Hospital not found.'}, status=status.HTTP_404_NOT_FOUND)

    if request.method == 'GET':
        return Response(list_hospital_invitations(hospital), status=status.HTTP_200_OK)

    if not isinstance(request.data, dict):
        return Response(
            {'detail': 'Request body must be a JSON object.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    unknown_fields = sorted(set(request.data.keys()) - ALLOWED_INVITATION_CREATE_FIELDS)
    if unknown_fields:
        return Response(
            {'detail': f"Unexpected field(s): {', '.join(unknown_fields)}."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    profile = get_staff_profile(request.user)
    expires_hours = request.data.get('expiresHours', 48)
    try:
        invitation, raw_code = create_staff_invitation(
            hospital=hospital,
            role=request.data.get('role'),
            intended_email=request.data.get('intendedEmail'),
            expires_hours=expires_hours,
            actor=request.user,
            allow_hospital_admin=False,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except InvitationValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except InvitationNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except InvitationPermissionError as exc:
        _log_service_access_denied(
            request, profile, exc, target_type='HOSPITAL', target_id=hospital_code
        )
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)

    payload = _serialize_staff_invitation(invitation)
    payload['invitationCode'] = raw_code
    return Response(payload, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([IsAuthenticated, HasHospitalScope, IsHospitalAdminForHospital, StaffInvitationsEnabled])
def revoke_staff_invitation_view(request, hospital_code, invitation_id):
    """Revoke an active staff invitation belonging to this hospital."""
    hospital = Hospital.objects.filter(code=hospital_code).first()
    if hospital is None:
        return Response({'detail': 'Hospital not found.'}, status=status.HTTP_404_NOT_FOUND)

    profile = get_staff_profile(request.user)
    try:
        payload = revoke_staff_invitation(
            hospital=hospital,
            invitation_id=invitation_id,
            actor=request.user,
            profile=profile,
            request_meta=_request_meta(request),
        )
    except InvitationNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except InvitationConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(payload, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([StaffInvitationsEnabled])
@throttle_classes([InviteVerifyEmailRateThrottle])
def invite_verify_email_view(request):
    """Send a 6-digit email ownership verification code for a valid invitation."""
    if not isinstance(request.data, dict):
        return Response(
            {'detail': 'Request body must be a JSON object.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    unknown_fields = sorted(set(request.data.keys()) - ALLOWED_INVITE_VERIFY_FIELDS)
    if unknown_fields:
        return Response(
            {'detail': f"Unexpected field(s): {', '.join(unknown_fields)}."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        payload = request_invitation_email_verification(
            request.data.get('invitationCode'),
            request.data.get('email'),
        )
    except InvitationValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response(payload, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([StaffInvitationsEnabled])
@throttle_classes([InviteRedeemRateThrottle])
def invite_redeem_view(request):
    """Redeem a verified staff invitation with strict payload allowlisting."""
    if not isinstance(request.data, dict):
        return Response(
            {'detail': 'Request body must be a JSON object.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    unknown_fields = sorted(set(request.data.keys()) - ALLOWED_INVITE_REDEEM_FIELDS)
    if unknown_fields:
        return Response(
            {'detail': f"Unexpected field(s): {', '.join(unknown_fields)}."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        payload = redeem_staff_invitation(
            request.data.get('invitationCode'),
            request.data.get('email'),
            request.data.get('verificationCode'),
            request.data.get('username'),
            request.data.get('password'),
            request_meta=_request_meta(request),
        )
    except InvitationValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except InvitationConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(payload, status=status.HTTP_201_CREATED)


@api_view(['GET', 'PATCH'])
@permission_classes([IsAuthenticated])
def city_capacity(request):
    """Return ward counts for the assigned city. Never expose individual bed or visit data."""
    profile = get_staff_profile(request.user)
    if not (profile and profile.role == StaffProfile.Role.CITY_AUTHORITY
            and profile.managed_city_id and profile.hospital_id is None):
        return Response({'detail': 'A city assignment is required.'}, status=403)
    if request.method == 'PATCH':
        return _set_practice_desks(request, profile)

    wards = Ward.objects.filter(
        hospital__in=active_sites().filter(city_id=profile.managed_city_id)
    ).select_related('hospital').annotate(
        physical=Count('beds'),
        available=Count('beds', filter=Q(beds__status=Bed.BedStatus.AVAILABLE)),
        pending=Count('beds', filter=Q(beds__status=Bed.BedStatus.PENDING_CHECK)),
    ).order_by('hospital__name', 'ward_type')
    facilities = {}
    for ward in wards:
        hospital = ward.hospital
        item = facilities.setdefault(hospital.code, {
            'code': hospital.code, 'name': hospital.name, 'area': hospital.area,
            'paused': hospital.public_status_paused, 'wards': [],
            'practiceDesks': hospital.practice_opd_desks if practice_enabled() else None,
        })
        item['wards'].append({
            'id': str(ward.pk), 'name': ward.name, 'wardType': ward.ward_type,
            'physicalCapacity': ward.physical, 'operationalCapacity': ward.physical - ward.pending,
            'availableCount': ward.available, 'pendingCount': ward.pending,
        })
    if practice_enabled():
        add_city_reports(facilities)
    return Response({'cityId': profile.managed_city_id, 'hospitals': list(facilities.values())},
                    headers={'Cache-Control': 'no-store'})


@api_view(['POST'])
@permission_classes([IsAuthenticated, HasHospitalScope, CanMarkBedReady])
@transaction.atomic
def confirm_bed_counts(request, hospital_code):
    """Attest to an exact staff snapshot. Never release a pending bed or edit its timestamp."""
    profile = get_staff_profile(request.user)
    if not practice_enabled() or not profile or profile.hospital.code != hospital_code:
        return Response(status=403)
    body = request.data
    if (not isinstance(body, dict) or set(body) != {'versions'}
            or not isinstance(body['versions'], dict) or not body['versions']
            or any(type(v) is not int for v in body['versions'].values())):
        return Response({'detail': 'Review the bed list before confirming.'}, status=400)
    # Allocation locks its ward and each bed mutation locks its bed. Take both in order.
    wards = list(Ward.objects.select_for_update().filter(hospital=profile.hospital)
                 .order_by('pk').values_list('pk', flat=True))
    beds = list(Bed.objects.select_for_update().filter(ward_id__in=wards)
                .order_by('pk').values_list('pk', 'version', 'status'))
    if {str(pk): version for pk, version, _ in beds} != body['versions']:
        return Response({'detail': 'Beds changed. Review the latest counts and try again.'}, status=409)
    if any(state == Bed.BedStatus.PENDING_CHECK for _, _, state in beds):
        return Response({'detail': 'Check the pending beds first.'}, status=409)
    event = record_audit_event(
        action=AuditEvent.Action.ADMIN_RECORD_CHANGED, outcome=AuditEvent.Outcome.SUCCESS,
        hospital=profile.hospital, actor=request.user, profile=profile, target_type='BED_REPORT',
        target_id=hospital_code, reason_code=CONFIRMATION, request_path=request.path,
        metadata={'quantity': len(beds)},
    )
    return Response({'confirmedAt': event.created_at.isoformat()}, headers={'Cache-Control': 'no-store'})


@transaction.atomic
def _set_practice_desks(request, profile):
    if not practice_enabled():
        return Response(status=403)
    body = request.data
    if not isinstance(body, dict) or set(body) != {'hospitalCode', 'desks', 'previous'}:
        return Response({'detail': 'Provide only the hospital and desk counts.'}, status=400)
    if (not isinstance(body['hospitalCode'], str)
            or any(type(body[k]) is not int or not 1 <= body[k] <= 20 for k in ('desks', 'previous'))):
        return Response({'detail': 'Choose a whole number of desks from 1 to 20.'}, status=400)
    hospital = active_sites().select_for_update().filter(
        code=body['hospitalCode'], city_id=profile.managed_city_id,
        practice_opd_desks__isnull=False,
    ).first()
    if not hospital:
        return Response(status=403)
    if body['previous'] != hospital.practice_opd_desks:
        return Response({'detail': 'This count changed. Refresh capacity and try again.'}, status=409)
    hospital.practice_opd_desks = body['desks']
    hospital.save(update_fields=['practice_opd_desks', 'updated_at'])
    record_audit_event(
        action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED, outcome=AuditEvent.Outcome.SUCCESS,
        hospital=hospital, actor=request.user, profile=profile, target_type='HOSPITAL',
        target_id=hospital.code, request_path=request.path,
        metadata={'previousDesks': body['previous'], 'practiceDesks': body['desks']},
    )
    return Response({'practiceDesks': hospital.practice_opd_desks})
