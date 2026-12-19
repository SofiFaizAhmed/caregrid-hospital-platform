from rest_framework.permissions import BasePermission

from .models import StaffProfile


def get_staff_profile(user):
    """Fetch a user's StaffProfile with its Hospital in one query, or None."""
    if not user or not user.is_authenticated:
        return None
    return (
        StaffProfile.objects.select_related('hospital')
        .filter(user=user)
        .first()
    )


class HasHospitalScope(BasePermission):
    """Allow CITY_AUTHORITY any hospital; restrict staff strictly to their own."""

    message = 'You do not have permission to access records for this hospital.'

    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        if profile is None:
            return False

        if profile.role == StaffProfile.Role.CITY_AUTHORITY:
            return True

        hospital_code = view.kwargs.get('hospital_code')
        if not hospital_code or profile.hospital_id is None:
            return False

        return profile.hospital.code == hospital_code
