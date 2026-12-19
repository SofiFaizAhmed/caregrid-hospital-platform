from datetime import timezone as dt_timezone

from django.db import DatabaseError, connection
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.views import TokenObtainPairView

from .models import Bed, Hospital
from .permissions import HasHospitalScope, get_staff_profile
from .serializers import CareGridTokenObtainPairSerializer
from .services import get_city_availability_payload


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
        .select_related('ward')
        .order_by('ward__ward_type', 'ward__name', 'bed_number')
    )

    payload_beds = [
        {
            'id': str(bed.id),
            'bedNumber': bed.bed_number,
            'wardName': bed.ward.name,
            'wardType': bed.ward.ward_type,
            'status': bed.status,
            'holdExpiresAt': (
                bed.hold_expires_at.astimezone(dt_timezone.utc)
                .replace(microsecond=0)
                .isoformat()
                .replace('+00:00', 'Z')
                if bed.hold_expires_at
                else None
            ),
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
