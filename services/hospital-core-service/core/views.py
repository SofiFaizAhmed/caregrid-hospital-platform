from django.db import DatabaseError, connection
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from .services import get_city_availability_payload


@api_view(['GET'])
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
