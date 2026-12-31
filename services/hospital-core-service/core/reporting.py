"""Small projections of committed practice activity, scoped by the caller."""
from datetime import timedelta
from uuid import uuid4

from django.contrib.auth.hashers import UNUSABLE_PASSWORD_PREFIX
from django.db import transaction
from django.db.models import F, Max, Q, Window
from django.http import HttpResponseNotFound, JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET
from django.db.models.functions import RowNumber
from django.utils import timezone

from .models import AuditEvent, StaffProfile
from .portfolio import practice_enabled

Action = AuditEvent.Action
REVIEW_AFTER = timedelta(minutes=30)  # Training reminder only.
CONFIRMATION = 'BED_COUNTS_CONFIRMED'
BED_CHANGE = Q(action__in=[
    Action.BED_HELD, Action.BED_HOLD_RELEASED, Action.PATIENT_ADMITTED,
    Action.BED_DISCHARGED, Action.BED_MARKED_READY,
])
CONFIRMED = Q(action=Action.ADMIN_RECORD_CHANGED, reason_code=CONFIRMATION, target_type='BED_REPORT')
OPD_CHANGE = Q(action__in=[
    Action.OPD_QUEUE_CREATED, Action.OPD_QUEUE_UPDATED, Action.OPD_TOKEN_ISSUED,
    Action.OPD_TOKEN_CALLED, Action.OPD_TOKEN_UPDATED,
])
TEAM_ROLES = {
    StaffProfile.Role.TRIAGE_NURSE: 'Nurse', StaffProfile.Role.DOCTOR: 'Doctor',
    StaffProfile.Role.HOSPITAL_ADMIN: 'Hospital admin', StaffProfile.Role.CITY_AUTHORITY: 'City admin',
}


# One process serves the rehearsal. These opaque hints never replace the normal DB reads.
# A restart or a missed hint is harmless because each dashboard also reconciles on a timer.
_hints = {key: uuid4().hex for key in ('beds', 'queue', 'capacity')}


@require_GET
@never_cache
def change_hints(request):
    if not practice_enabled():
        return HttpResponseNotFound()
    return JsonResponse(_hints.copy())


def notify_after_commit(event):
    if not practice_enabled() or event.outcome != AuditEvent.Outcome.SUCCESS or not event.hospital_id:
        return
    if event.action.startswith('OPD_'):
        key = 'queue'
    elif event.action == Action.HOSPITAL_PROFILE_UPDATED and 'practiceDesks' in event.metadata:
        key = 'capacity'
    elif event.action in (
        Action.BED_HELD, Action.BED_HOLD_RELEASED, Action.BED_DISCHARGED, Action.PATIENT_ADMITTED,
        Action.BEDS_ADDED, Action.BED_MARKED_READY, Action.PUBLIC_PORTAL_PAUSED, Action.PUBLIC_PORTAL_RESUMED,
    ) or event.reason_code == CONFIRMATION:
        key = 'beds'
    else:
        return
    transaction.on_commit(lambda: _hints.update({key: uuid4().hex}))


def _events(codes):
    # Duplicate admissions can log a replay. They do not count as new activity.
    return AuditEvent.objects.filter(
        hospital__code__in=codes, outcome=AuditEvent.Outcome.SUCCESS, actor_role__in=TEAM_ROLES,
    ).exclude(metadata__contains={'replayed': True})


def reports_for(codes):
    """Keep names, raw audit metadata, IDs and individual bed details off the directory."""
    rows = (_events(codes).filter(BED_CHANGE | CONFIRMED | OPD_CHANGE)
            .order_by().values('hospital__code')
            .annotate(changed=Max('created_at', filter=BED_CHANGE),
                      checked=Max('created_at', filter=CONFIRMED),
                      queue=Max('created_at', filter=OPD_CHANGE)))
    lookup = {r['hospital__code']: r for r in rows}
    cutoff = timezone.now() - REVIEW_AFTER
    reports = {}
    for code in codes:
        row = lookup.get(code, {})
        checked, changed, queue = row.get('checked'), row.get('changed'), row.get('queue')
        confirmed = bool(checked and (not changed or checked >= changed))
        latest = checked if confirmed else changed
        reports[code] = {
            'bedAt': latest.isoformat() if latest else None,
            'bedAction': 'confirmed' if confirmed else 'updated' if changed else None,
            'reviewDue': not latest or latest < cutoff,
            'queueAt': queue.isoformat() if queue else None,
        }
    return reports


def _describe(event):
    action, meta = event.action, event.metadata
    if action == Action.ADMIN_RECORD_CHANGED:
        return 'Confirmed bed counts'
    if action == Action.BEDS_ADDED:
        n = meta.get('quantity', 0)
        return f"Added {n} {meta.get('wardType', '')} {'bed' if n == 1 else 'beds'} for review"
    if action == Action.HOSPITAL_PROFILE_UPDATED:
        for label, field in [('OPD desks', 'Desks'), ('Vehicles', 'Vehicles')]:
            if 'practice' + field in meta:
                return f"{label} · {meta.get('previous' + field)} → {meta['practice' + field]}"
    if action == Action.BED_MARKED_READY:
        return f"Marked {meta.get('wardType', '')} bed available"
    if action == Action.PRACTICE_TRIP_UPDATED:
        return 'Practice trip · ' + str(meta.get('toStatus', '')).replace('_', ' ').lower()
    return event.get_action_display()


def add_city_reports(facilities):
    """One bounded timeline per site. No visitor identities, patient references or raw events."""
    reports = reports_for(list(facilities))
    for code, site in facilities.items():
        site.update(report=reports[code], activity=[], team={'nurses': 0, 'doctors': 0})
    profiles = StaffProfile.objects.filter(
        hospital__code__in=facilities, user__is_active=True, role__in=['TRIAGE_NURSE', 'DOCTOR'],
    ).exclude(user__password__startswith=UNUSABLE_PASSWORD_PREFIX).exclude(
        user__password=''
    ).values_list('hospital__code', 'role')
    for code, role in profiles:
        facilities[code]['team']['nurses' if role == 'TRIAGE_NURSE' else 'doctors'] += 1

    recent = (_events(list(facilities)).filter(
        BED_CHANGE | CONFIRMED | OPD_CHANGE | Q(action__in=[
            Action.BEDS_ADDED, Action.HOSPITAL_PROFILE_UPDATED, Action.PUBLIC_PORTAL_PAUSED,
            Action.PUBLIC_PORTAL_RESUMED, Action.PRACTICE_TRIP_UPDATED,
        ])
    ).annotate(position=Window(RowNumber(), partition_by=[F('hospital_id')],
                               order_by=[F('created_at').desc(), F('id').desc()]))
        .filter(position__lte=5).select_related('hospital').order_by('position'))
    for event in recent:
        facilities[event.hospital.code]['activity'].append({
            'at': event.created_at.isoformat(), 'role': TEAM_ROLES[event.actor_role],
            'by': event.actor_username, 'change': _describe(event),
        })
