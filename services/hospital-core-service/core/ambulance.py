"""Fictional portfolio exercise. No transport, geolocation or notification integrations."""
from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.utils.cache import add_never_cache_headers
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from .models import AuditEvent, PracticeTrip, PublicUserProfile, StaffProfile
from .portfolio import active_sites, practice_enabled
from .services import AccessProfileError, record_audit_event, resolve_user_access_profile

State = PracticeTrip.State
ACTIVE = (State.REQUESTED, State.ASSIGNED, State.EN_ROUTE)
NEXT = {
    'accept': (State.REQUESTED, State.ASSIGNED),
    'depart': (State.ASSIGNED, State.EN_ROUTE),
    'complete': (State.EN_ROUTE, State.COMPLETED),
    'cancel': (State.REQUESTED, State.CANCELLED),
}


def _conflict(message):
    return Response({'detail': message}, status=409)


def _trip_data(trip):
    return {'id': str(trip.id), 'state': trip.state, 'unit': trip.unit}


def _visitor_status(profile):
    trip = (PracticeTrip.objects.filter(visitor=profile, hospital__in=active_sites())
            .select_related('hospital').order_by('-created_at').first())
    if not trip:
        return Response({'trip': None})
    return Response({'trip': {
        **_trip_data(trip), 'hospitalCode': trip.hospital.code, 'hospitalName': trip.hospital.name,
    }})


def _dashboard(hospital, manager):
    trips = PracticeTrip.objects.filter(hospital=hospital)
    active = list(trips.filter(state__in=ACTIVE).order_by('created_at'))
    busy = sum(t.unit is not None for t in active)
    summary = {
        'hospitalCode': hospital.code, 'total': hospital.practice_vehicles,
        'available': hospital.practice_vehicles - busy,
        'waiting': len(active) - busy, 'completed': trips.filter(state=State.COMPLETED).count(),
    }
    if not manager:
        summary['trips'] = [_trip_data(t) for t in active]
    return Response(summary)


def _resize(access, hospital, body):
    if (set(body) != {'action', 'hospitalCode', 'total', 'previous'}
            or any(type(body[k]) is not int or not 0 <= body[k] <= 20 for k in ('total', 'previous'))):
        raise ValidationError({'detail': 'Choose a whole fleet size between 0 and 20.'})
    if hospital.practice_vehicles != body['previous']:
        return _conflict('Fleet size changed. Refresh before saving.')
    if PracticeTrip.objects.filter(hospital=hospital, state__in=ACTIVE, unit__gt=body['total']).exists():
        return _conflict('A vehicle you would remove is busy. Complete its trip first.')
    hospital.practice_vehicles = body['total']
    hospital.save(update_fields=['practice_vehicles', 'updated_at'])
    record_audit_event(
        action=AuditEvent.Action.HOSPITAL_PROFILE_UPDATED, outcome=AuditEvent.Outcome.SUCCESS,
        actor=access.user, profile=access.staff_profile, hospital=hospital,
        target_type='HOSPITAL', target_id=hospital.code,
        metadata={'previousVehicles': body['previous'], 'practiceVehicles': body['total']},
    )
    return _dashboard(hospital, True)


def _change_trip(access, hospital, body):
    visitor = access.public_profile
    action = body['action']
    trips = PracticeTrip.objects.filter(hospital=hospital)
    if action == 'request':
        if not visitor:
            raise PermissionDenied()
        if set(body) != {'action', 'hospitalCode'}:
            raise ValidationError({'detail': 'Only the practice hospital is required.'})
        # One visitor can submit concurrently at different hospitals. Serialize on that profile.
        PublicUserProfile.objects.select_for_update().get(pk=visitor.pk)
        if PracticeTrip.objects.filter(visitor=visitor, state__in=ACTIVE).exists():
            return _conflict('You already have an active practice request. Check its status.')
        if hospital.public_status_paused or not hospital.practice_vehicles:
            return _conflict('Practice requests are unavailable here. Choose another hospital.')
        previous = ''
        trip = PracticeTrip.objects.create(visitor=visitor, hospital=hospital)
    else:
        if action not in NEXT or set(body) != {'action', 'hospitalCode', 'tripId'}:
            raise ValidationError({'detail': 'Choose a valid practice trip and action.'})
        if visitor and action != 'cancel':
            raise PermissionDenied()
        try:
            trip_id = UUID(str(body['tripId']))
        except ValueError:
            raise ValidationError({'detail': 'Invalid practice request.'})
        if visitor:
            trips = trips.filter(visitor=visitor)
        trip = trips.select_for_update().filter(pk=trip_id).first()
        if not trip:
            raise NotFound()
        previous, new_state = NEXT[action]
        if trip.state != previous:
            return _conflict('This request has changed. Refresh to see its current status.')
        if action == 'accept':
            busy = trips.filter(state__in=ACTIVE).values_list('unit', flat=True)
            available = sorted(set(range(1, hospital.practice_vehicles + 1)).difference(busy))
            if not available:
                return _conflict('All practice vehicles are busy. Try after a trip ends.')
            trip.unit = available[0]
        trip.state = new_state
        trip.save(update_fields=['state', 'unit'])
    record_audit_event(
        action=AuditEvent.Action.PRACTICE_TRIP_UPDATED, outcome=AuditEvent.Outcome.SUCCESS,
        hospital=hospital, actor=access.user, actor_role=access.role, target_type='PRACTICE_TRIP',
        target_id=str(trip.pk), metadata={'fromStatus': previous, 'toStatus': trip.state},
    )
    return _visitor_status(visitor) if visitor else _dashboard(hospital, False)


class TripWriteThrottle(UserRateThrottle):
    scope = 'portfolio_trip_write'

    def allow_request(self, request, view):
        if request.method != 'POST' or not settings.HOSTED_PORTFOLIO:
            return True
        return super().allow_request(request, view)


@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated])
@throttle_classes([TripWriteThrottle])
def practice_ambulance(request):
    if not practice_enabled():
        raise NotFound()
    try:
        access = resolve_user_access_profile(request.user)
    except AccessProfileError:
        raise PermissionDenied()
    response = _handle(request, access)
    add_never_cache_headers(response)
    return response


@transaction.atomic
def _handle(request, access):
    writing = request.method == 'POST'
    if not writing and access.public_profile:
        return _visitor_status(access.public_profile)

    profile = access.staff_profile
    manager = access.role == StaffProfile.Role.CITY_AUTHORITY
    sites = active_sites().filter(practice_vehicles__isnull=False)
    if manager:
        if not profile.managed_city_id or access.hospital:
            raise PermissionDenied()
        sites = sites.filter(city_id=profile.managed_city_id)
    elif not access.public_profile:
        if access.role not in (StaffProfile.Role.TRIAGE_NURSE, StaffProfile.Role.DOCTOR):
            raise PermissionDenied()
        sites = sites.filter(pk=access.hospital.pk)

    body = request.data if writing else request.query_params
    if not isinstance(body, dict) or not isinstance(body.get('hospitalCode'), str):
        raise ValidationError({'detail': 'Choose a practice hospital.'})
    if writing:
        if not isinstance(body.get('action'), str):
            raise ValidationError({'detail': 'Choose a practice action.'})
        if manager != (body['action'] == 'resize'):
            raise PermissionDenied()
        # Fleet changes and trip assignments at one hospital share the same lock.
        sites = sites.select_for_update()
    hospital = sites.filter(code=body['hospitalCode']).first()
    if not hospital:
        raise NotFound()
    if not writing:
        return _dashboard(hospital, manager)
    if manager:
        return _resize(access, hospital, body)
    return _change_trip(access, hospital, body)
