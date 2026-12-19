from datetime import timezone as dt_timezone

from django.db.models import Count, Q
from django.utils import timezone

from .models import Bed, Hospital, Ward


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

    updated_at = (
        timezone.now()
        .astimezone(dt_timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace('+00:00', 'Z')
    )

    return {
        'updatedAt': updated_at,
        'hospitals': hospitals,
    }
