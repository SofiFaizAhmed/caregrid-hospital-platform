import uuid

from django.db import DatabaseError, connection
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework_simplejwt.views import TokenObtainPairView

from .models import Bed, Hospital
from .permissions import (
    CanManageHospitalBeds,
    CanManageHospitalQueue,
    CanMarkBedReady,
    HasHospitalScope,
    get_staff_profile,
)
from .serializers import CareGridTokenObtainPairSerializer
from .services import (
    BadRequestError,
    BedConflictError,
    BedNotFoundError,
    BedPermissionError,
    QueueConflictError,
    QueueNotFoundError,
    QueuePermissionError,
    QueueValidationError,
    TokenNotFoundError,
    admit_patient,
    call_next_opd_token,
    create_opd_queue,
    discharge_bed,
    format_utc_iso,
    get_city_availability_payload,
    get_public_token_status,
    hold_bed,
    issue_opd_token,
    list_hospital_opd_queues,
    list_queue_tokens,
    mark_bed_ready,
    release_bed_hold,
    update_opd_token,
)


class PublicTokenLookupThrottle(AnonRateThrottle):
    scope = 'public_token_lookup'


class CareGridTokenObtainPairView(TokenObtainPairView):
    """Public login endpoint returning access and refresh JWTs with RBAC claims."""

    permission_classes = [AllowAny]
    serializer_class = CareGridTokenObtainPairSerializer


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
def city_availability(request):
    """Public read endpoint returning aggregate bed availability across active hospitals."""
    return Response(get_city_availability_payload(), status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([AllowAny])
@throttle_classes([PublicTokenLookupThrottle])
def public_token_status(request, tracking_code):
    """Public zero-PII endpoint returning live OPD queue position by tracking code."""
    try:
        payload = get_public_token_status(tracking_code)
    except TokenNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)

    return Response(payload, status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def auth_me(request):
    """Return the authenticated staff user's role and hospital scope."""
    profile = get_staff_profile(request.user)
    return Response(
        {
            'username': request.user.username,
            'role': profile.role if profile else None,
            'hospitalCode': (
                profile.hospital.code
                if profile and profile.hospital_id is not None
                else None
            ),
        },
        status=status.HTTP_200_OK,
    )


@api_view(['GET'])
@permission_classes([IsAuthenticated, HasHospitalScope])
def hospital_beds(request, hospital_code):
    """Protected multi-tenant endpoint listing individual beds for one hospital."""
    hospital = Hospital.objects.filter(code=hospital_code, is_active=True).first()
    if hospital is None:
        return Response(
            {'detail': 'Active hospital not found.'},
            status=status.HTTP_404_NOT_FOUND,
        )

    beds = (
        Bed.objects.filter(ward__hospital=hospital)
        .select_related('ward', 'held_by')
        .order_by('ward__ward_type', 'ward__name', 'bed_number')
    )

    payload_beds = [
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'heldBy': bed.held_by.username if bed.held_by_id else None,
            'holdExpiresAt': format_utc_iso(bed.hold_expires_at),
            'version': bed.version,
        }
        for bed in beds
    ]

    return Response(
        {
            'hospitalCode': hospital.code,
            'beds': payload_beds,
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def hold_bed_view(request, bed_id):
    """Atomically place a 15-minute hold on an available or expired-hold bed."""
    profile = get_staff_profile(request.user)
    try:
        bed = hold_bed(bed_id=bed_id, user=request.user, profile=profile)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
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
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def release_bed_hold_view(request, bed_id):
    """Release a HELD bed back to AVAILABLE (owner, admin, or expired hold)."""
    profile = get_staff_profile(request.user)
    try:
        bed = release_bed_hold(bed_id=bed_id, user=request.user, profile=profile)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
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
        },
        status=status.HTTP_200_OK,
    )


@api_view(['POST'])
@permission_classes([IsAuthenticated, CanManageHospitalBeds])
def discharge_bed_view(request, bed_id):
    """Move an OCCUPIED bed to CLEANING and close any active Admission rows."""
    profile = get_staff_profile(request.user)
    try:
        bed, discharged_ids = discharge_bed(
            bed_id=bed_id,
            user=request.user,
            profile=profile,
        )
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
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
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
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
        )
    except BadRequestError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except BedNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except BedPermissionError as exc:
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
            profile=profile,
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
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
            return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
        return Response(payload, status=status.HTTP_200_OK)

    try:
        token_payload = issue_opd_token(
            queue_id,
            patient_reference=request.data.get('patientReference'),
            priority=request.data.get('priority'),
            user=request.user,
            profile=profile,
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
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
        )
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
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
        )
    except QueueValidationError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    except QueueNotFoundError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)
    except QueuePermissionError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except QueueConflictError as exc:
        return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)

    return Response(token_payload, status=status.HTTP_200_OK)
