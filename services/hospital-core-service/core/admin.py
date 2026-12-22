from django.contrib import admin
from django.db import transaction

from .models import (
    Admission,
    AuditEvent,
    Bed,
    BedAdditionBatch,
    Hospital,
    OpdQueue,
    OpdToken,
    PublicUserProfile,
    StaffProfile,
    Ward,
)
from .services import extract_client_ip, record_audit_event


class AuditedModelAdminMixin:
    """Record append-only AuditEvent rows for direct Django Admin edits/deletes.

    Note: ModelAdmin hooks only cover operations through /admin/ — they do NOT
    intercept raw SQL queries, Django shell edits, or direct ORM calls.
    """

    @staticmethod
    def _resolve_hospital(obj):
        if isinstance(obj, Hospital):
            return obj
        if hasattr(obj, 'hospital_id'):
            return obj.hospital
        if hasattr(obj, 'ward_id') and obj.ward_id is not None:
            return obj.ward.hospital
        if hasattr(obj, 'queue_id') and obj.queue_id is not None:
            return obj.queue.hospital
        return None

    @staticmethod
    def _resolve_actor_profile_and_role(user):
        if user is None or not getattr(user, 'is_authenticated', False):
            return None, 'ANONYMOUS'
        try:
            profile = user.staff_profile
        except StaffProfile.DoesNotExist:
            profile = None
        if profile is not None:
            return profile, profile.role
        if getattr(user, 'is_superuser', False):
            return None, 'SUPERUSER'
        return None, 'DJANGO_ADMIN'

    def save_model(self, request, obj, form, change):
        changed_fields = sorted(str(name) for name in (getattr(form, 'changed_data', None) or []))
        admin_operation = 'update' if change else 'create'
        target_type = obj._meta.model_name.upper()
        profile, actor_role = self._resolve_actor_profile_and_role(request.user)

        with transaction.atomic():
            super().save_model(request, obj, form, change)
            record_audit_event(
                action=AuditEvent.Action.ADMIN_RECORD_CHANGED,
                outcome=AuditEvent.Outcome.SUCCESS,
                hospital=self._resolve_hospital(obj),
                actor=request.user,
                profile=profile,
                actor_role=actor_role,
                target_type=target_type,
                target_id=str(obj.pk),
                request_path=request.path,
                source_ip=extract_client_ip(request),
                metadata={
                    'adminOperation': admin_operation,
                    # Record field names only — never raw values — so PII/secrets cannot leak.
                    'changedFields': changed_fields,
                },
            )

    def delete_model(self, request, obj):
        hospital = self._resolve_hospital(obj)
        target_type = obj._meta.model_name.upper()
        target_id = str(obj.pk)
        profile, actor_role = self._resolve_actor_profile_and_role(request.user)

        with transaction.atomic():
            super().delete_model(request, obj)
            record_audit_event(
                action=AuditEvent.Action.ADMIN_RECORD_DELETED,
                outcome=AuditEvent.Outcome.SUCCESS,
                hospital=hospital,
                actor=request.user,
                profile=profile,
                actor_role=actor_role,
                target_type=target_type,
                target_id=target_id,
                request_path=request.path,
                source_ip=extract_client_ip(request),
                metadata={
                    'adminOperation': 'delete',
                },
            )

    def delete_queryset(self, request, queryset):
        profile, actor_role = self._resolve_actor_profile_and_role(request.user)
        source_ip = extract_client_ip(request)

        with transaction.atomic():
            targets = [
                (
                    self._resolve_hospital(obj),
                    obj._meta.model_name.upper(),
                    str(obj.pk),
                )
                for obj in list(queryset)
            ]
            super().delete_queryset(request, queryset)
            for hospital, target_type, target_id in targets:
                record_audit_event(
                    action=AuditEvent.Action.ADMIN_RECORD_DELETED,
                    outcome=AuditEvent.Outcome.SUCCESS,
                    hospital=hospital,
                    actor=request.user,
                    profile=profile,
                    actor_role=actor_role,
                    target_type=target_type,
                    target_id=target_id,
                    request_path=request.path,
                    source_ip=source_ip,
                    metadata={
                        'adminOperation': 'delete',
                    },
                )


@admin.register(Hospital)
class HospitalAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = (
        'code',
        'name',
        'area',
        'city',
        'distance_km',
        'avg_opd_wait_mins',
        'is_active',
        'public_status_paused',
        'public_paused_at',
        'public_paused_by',
        'updated_at',
    )
    list_filter = ('city', 'area', 'is_active', 'public_status_paused')
    search_fields = ('code', 'name', 'area', 'emergency_phone', 'public_pause_reason')
    list_select_related = ('public_paused_by',)
    readonly_fields = ('id', 'created_at', 'updated_at')


@admin.register(Ward)
class WardAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = ('name', 'ward_type', 'hospital')
    list_filter = ('ward_type', 'hospital')
    search_fields = ('name', 'hospital__name', 'hospital__code')
    list_select_related = ('hospital',)
    readonly_fields = ('id',)


@admin.register(Bed)
class BedAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = (
        'bed_number',
        'status',
        'ward',
        'hospital_name',
        'held_by',
        'hold_expires_at',
        'version',
        'updated_at',
    )
    list_filter = ('status', 'ward__ward_type', 'ward__hospital')
    search_fields = (
        'bed_number',
        'ward__name',
        'ward__hospital__name',
        'ward__hospital__code',
        'held_by__username',
    )
    list_select_related = ('ward', 'ward__hospital', 'held_by')
    readonly_fields = ('id', 'updated_at')

    @admin.display(description='Hospital', ordering='ward__hospital__name')
    def hospital_name(self, obj):
        return obj.ward.hospital.name


@admin.register(BedAdditionBatch)
class BedAdditionBatchAdmin(admin.ModelAdmin):
    """Strictly read-only admin view preserving idempotency batch history."""

    list_display = (
        'created_at',
        'hospital',
        'ward',
        'quantity',
        'idempotency_key',
        'created_by',
    )
    list_filter = ('hospital', 'ward__ward_type')
    search_fields = ('hospital__code', 'ward__name', 'idempotency_key', 'created_by__username')
    list_select_related = ('hospital', 'ward', 'created_by')
    readonly_fields = (
        'id',
        'hospital',
        'ward',
        'idempotency_key',
        'quantity',
        'bed_numbers',
        'created_by',
        'created_at',
    )
    actions = None

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(StaffProfile)
class StaffProfileAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = ('user', 'role', 'hospital', 'updated_at')
    list_filter = ('role', 'hospital')
    search_fields = ('user__username', 'user__email', 'hospital__name', 'hospital__code')
    list_select_related = ('user', 'hospital')
    readonly_fields = ('created_at', 'updated_at')


@admin.register(PublicUserProfile)
class PublicUserProfileAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = ('user', 'saved_city', 'created_at', 'updated_at')
    list_filter = ('saved_city',)
    search_fields = ('user__username', 'saved_city')
    list_select_related = ('user',)
    readonly_fields = ('created_at', 'updated_at')


@admin.register(Admission)
class AdmissionAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = (
        'patient_reference',
        'status',
        'hospital',
        'bed',
        'admitted_by',
        'discharged_by',
        'idempotency_key',
        'admitted_at',
        'discharged_at',
    )
    list_filter = ('status', 'hospital')
    search_fields = (
        'patient_reference',
        'idempotency_key',
        'bed__bed_number',
        'hospital__code',
        'admitted_by__username',
        'discharged_by__username',
    )
    list_select_related = ('hospital', 'bed', 'admitted_by', 'discharged_by')
    readonly_fields = ('id', 'admitted_at')


@admin.register(OpdQueue)
class OpdQueueAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = (
        'code',
        'name',
        'hospital',
        'is_active',
        'last_token_seq',
        'updated_at',
    )
    list_filter = ('is_active', 'hospital')
    search_fields = ('code', 'name', 'hospital__code', 'hospital__name')
    list_select_related = ('hospital',)
    readonly_fields = ('id', 'created_at', 'updated_at')


@admin.register(OpdToken)
class OpdTokenAdmin(AuditedModelAdminMixin, admin.ModelAdmin):
    list_display = (
        'display_number',
        'tracking_code',
        'queue',
        'service_date',
        'priority',
        'status',
        'missed_call_count',
        'patient_reference',
        'created_by',
        'called_at',
        'updated_at',
    )
    list_filter = ('status', 'priority', 'service_date', 'queue__hospital', 'queue')
    search_fields = (
        'display_number',
        'tracking_code',
        'patient_reference',
        'queue__code',
        'queue__hospital__code',
    )
    list_select_related = ('queue', 'queue__hospital', 'created_by', 'updated_by')
    readonly_fields = ('id', 'created_at', 'updated_at')


@admin.register(AuditEvent)
class AuditEventAdmin(admin.ModelAdmin):
    """Strictly read-only admin view (app-layer protection only)."""

    list_display = (
        'created_at',
        'action',
        'outcome',
        'hospital',
        'actor_username',
        'actor_role',
        'target_type',
        'target_id',
        'reason_code',
    )
    list_filter = ('action', 'outcome', 'actor_role', 'hospital')
    search_fields = (
        'actor_username',
        'reason_code',
        'target_type',
        'target_id',
        'request_path',
        'hospital__code',
    )
    list_select_related = ('hospital', 'actor')
    readonly_fields = (
        'id',
        'created_at',
        'hospital',
        'actor',
        'actor_username',
        'actor_role',
        'action',
        'outcome',
        'reason_code',
        'target_type',
        'target_id',
        'request_path',
        'source_ip',
        'metadata',
    )
    actions = None

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
