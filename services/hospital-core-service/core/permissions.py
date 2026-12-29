from rest_framework.permissions import BasePermission

from .models import AuditEvent, Hospital, StaffProfile
from .portfolio import site_allowed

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

PUBLIC_VISIBILITY_ROLES = frozenset({
    StaffProfile.Role.HOSPITAL_ADMIN,
    StaffProfile.Role.TRIAGE_NURSE,
})


def _resolve_staff_access(user):
    """Return (staff_profile, denial_reason_code) using the centralized fail-closed resolver."""
    from .services import AccessProfileError, resolve_user_access_profile

    try:
        resolved = resolve_user_access_profile(user)
    except AccessProfileError as exc:
        return None, exc.reason_code

    if resolved.account_type != 'STAFF':
        return None, 'PUBLIC_USER_FORBIDDEN'
    return resolved.staff_profile, None


def get_staff_profile(user):
    """Fetch a validated active StaffProfile (or None for public/missing/conflicting users)."""
    profile, _ = _resolve_staff_access(user)
    return profile


def _log_permission_denied(
    request,
    *,
    reason_code,
    profile=None,
    hospital_code=None,
):
    from .services import extract_client_ip, record_security_audit_event

    user = getattr(request, 'user', None)
    target_hospital = None
    if hospital_code:
        target_hospital = Hospital.objects.filter(code=hospital_code).first()
    elif profile is not None and profile.hospital_id is not None:
        target_hospital = profile.hospital

    actor_role = 'PUBLIC_USER' if reason_code == 'PUBLIC_USER_FORBIDDEN' else None
    record_security_audit_event(
        action=AuditEvent.Action.ACCESS_DENIED,
        outcome=AuditEvent.Outcome.DENIED,
        hospital=target_hospital,
        actor=user if (user is not None and user.is_authenticated) else None,
        profile=profile,
        actor_role=actor_role,
        reason_code=reason_code,
        target_type='HOSPITAL' if hospital_code else 'ENDPOINT',
        target_id=str(hospital_code or ''),
        request_path=getattr(request, 'path', ''),
        source_ip=extract_client_ip(request),
    )


class HasHospitalScope(BasePermission):
    """Hospital records are outside the remit of a scoped city capacity manager."""

    message = 'You do not have permission to access records for this hospital.'

    def has_permission(self, request, view):
        hospital_code = view.kwargs.get('hospital_code')
        profile, denial_reason = _resolve_staff_access(request.user)
        if profile is None:
            _log_permission_denied(
                request,
                reason_code=denial_reason or 'NO_STAFF_PROFILE',
                hospital_code=hospital_code,
            )
            return False

        if profile.role == StaffProfile.Role.CITY_AUTHORITY:
            return not profile.managed_city_id  # Existing read-only observer policy.

        if not hospital_code or profile.hospital_id is None:
            _log_permission_denied(
                request,
                reason_code='HOSPITAL_SCOPE_DENIED',
                profile=profile,
                hospital_code=hospital_code,
            )
            return False

        allowed = profile.hospital.code == hospital_code
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='HOSPITAL_SCOPE_DENIED',
                profile=profile,
                hospital_code=hospital_code,
            )
        return allowed


def can_allocate_beds(profile, hospital):
    if not profile or not hospital or not site_allowed(hospital):
        return False
    if profile.role == StaffProfile.Role.HOSPITAL_ADMIN:
        return profile.hospital_id == hospital.pk
    return bool(
        profile.role == StaffProfile.Role.CITY_AUTHORITY
        and profile.hospital_id is None
        and profile.managed_city_id
        and profile.managed_city_id == hospital.city_id
    )


class CanAllocateBeds(BasePermission):
    def has_permission(self, request, view):
        profile = get_staff_profile(request.user)
        code = view.kwargs.get('hospital_code')
        if can_allocate_beds(profile, Hospital.objects.filter(code=code).first()):
            return True
        _log_permission_denied(request, reason_code='HOSPITAL_SCOPE_DENIED',
                               profile=profile, hospital_code=code)
        return False


class CanManageHospitalBeds(BasePermission):
    """Allow only hospital-scoped clinical/admin roles to hold beds or admit."""

    message = 'Your role is not authorized to hold beds or create admissions.'

    def has_permission(self, request, view):
        profile, denial_reason = _resolve_staff_access(request.user)
        allowed = bool(
            profile is not None
            and profile.role in BED_MANAGEMENT_ROLES
            and profile.hospital_id is not None
        )
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='ROLE_NOT_AUTHORIZED' if profile else (denial_reason or 'NO_STAFF_PROFILE'),
                profile=profile,
                hospital_code=view.kwargs.get('hospital_code'),
            )
        return allowed


class CanMarkBedReady(BasePermission):
    """Allow only TRIAGE_NURSE or HOSPITAL_ADMIN to confirm cleaning and mark ready."""

    message = 'Only a triage nurse or hospital administrator can mark a bed ready.'

    def has_permission(self, request, view):
        profile, denial_reason = _resolve_staff_access(request.user)
        allowed = bool(
            profile is not None
            and profile.role in BED_READY_ROLES
            and profile.hospital_id is not None
        )
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='ROLE_NOT_AUTHORIZED' if profile else (denial_reason or 'NO_STAFF_PROFILE'),
                profile=profile,
                hospital_code=view.kwargs.get('hospital_code'),
            )
        return allowed


class CanManageHospitalQueue(BasePermission):
    """Allow only hospital-scoped clinical/admin staff to manage OPD queues."""

    message = 'Your role is not authorized to manage OPD queues.'

    def has_permission(self, request, view):
        profile, denial_reason = _resolve_staff_access(request.user)
        allowed = bool(
            profile is not None
            and profile.role in QUEUE_MANAGEMENT_ROLES
            and profile.hospital_id is not None
        )
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='ROLE_NOT_AUTHORIZED' if profile else (denial_reason or 'NO_STAFF_PROFILE'),
                profile=profile,
                hospital_code=view.kwargs.get('hospital_code'),
            )
        return allowed


class IsHospitalAdminForHospital(BasePermission):
    """Allow only HOSPITAL_ADMIN scoped to the target hospital."""

    message = 'Only a hospital administrator for this hospital can perform this action.'

    def has_permission(self, request, view):
        hospital_code = view.kwargs.get('hospital_code')
        profile, denial_reason = _resolve_staff_access(request.user)
        allowed = bool(
            profile is not None
            and profile.role == StaffProfile.Role.HOSPITAL_ADMIN
            and profile.hospital_id is not None
            and hospital_code
            and profile.hospital.code == hospital_code
        )
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='ROLE_NOT_AUTHORIZED' if profile else (denial_reason or 'NO_STAFF_PROFILE'),
                profile=profile,
                hospital_code=hospital_code,
            )
        return allowed


class CanManagePublicVisibility(BasePermission):
    """Allow only HOSPITAL_ADMIN or TRIAGE_NURSE of the target hospital."""

    message = 'Only a hospital administrator or triage nurse can pause or resume public availability.'

    def has_permission(self, request, view):
        hospital_code = view.kwargs.get('hospital_code')
        profile, denial_reason = _resolve_staff_access(request.user)
        allowed = bool(
            profile is not None
            and profile.role in PUBLIC_VISIBILITY_ROLES
            and profile.hospital_id is not None
            and hospital_code
            and profile.hospital.code == hospital_code
        )
        if not allowed:
            _log_permission_denied(
                request,
                reason_code='ROLE_NOT_AUTHORIZED' if profile else (denial_reason or 'NO_STAFF_PROFILE'),
                profile=profile,
                hospital_code=hospital_code,
            )
        return allowed
