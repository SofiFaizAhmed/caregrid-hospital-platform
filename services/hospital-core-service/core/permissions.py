from rest_framework.permissions import BasePermission

from .models import StaffProfile

BED_MANAGEMENT_ROLES = frozenset({
    StaffProfile.Role.TRIAGE_NURSE,
    StaffProfile.Role.DOCTOR,
    StaffProfile.Role.HOSPITAL_ADMIN,
})

BED_READY_ROLES = frozenset({
    StaffProfile.Role.TRIAGE_NURSE,
    StaffProfile.Role.HOSPITAL_ADMIN,
})

QUEUE_MANAGEMENT_ROLES = frozenset({
    StaffProfile.Role.TRIAGE_NURSE,
    StaffProfile.Role.DOCTOR,
    StaffProfile.Role.HOSPITAL_ADMIN,
})

CLINICAL_CONSULTATION_ROLES = frozenset({
    StaffProfile.Role.DOCTOR,
    StaffProfile.Role.HOSPITAL_ADMIN,
})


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


class CanManageHospitalBeds(BasePermission):
    """Allow only hospital-scoped clinical/admin roles to hold beds or admit."""

    message = 'Your role is not authorized to hold beds or create admissions.'

    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        return bool(
            profile is not None
            and profile.role in BED_MANAGEMENT_ROLES
            and profile.hospital_id is not None
        )


class CanMarkBedReady(BasePermission):
    """Allow only TRIAGE_NURSE or HOSPITAL_ADMIN to confirm cleaning and mark ready."""

    message = 'Only a triage nurse or hospital administrator can mark a bed ready.'

    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        return bool(
            profile is not None
            and profile.role in BED_READY_ROLES
            and profile.hospital_id is not None
        )


class CanManageHospitalQueue(BasePermission):
    """Allow only hospital-scoped clinical/admin staff to manage OPD queues."""

    message = 'Your role is not authorized to manage OPD queues.'

    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        return bool(
            profile is not None
            and profile.role in QUEUE_MANAGEMENT_ROLES
            and profile.hospital_id is not None
        )


class IsHospitalAdminForHospital(BasePermission):
    """Allow only HOSPITAL_ADMIN scoped to the target hospital."""

    message = 'Only a hospital administrator for this hospital can perform this action.'

    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        hospital_code = view.kwargs.get('hospital_code')
        return bool(
            profile is not None
            and profile.role == StaffProfile.Role.HOSPITAL_ADMIN
            and profile.hospital_id is not None
            and hospital_code
            and profile.hospital.code == hospital_code
        )
