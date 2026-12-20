from django.contrib import admin

from .models import (
    Admission,
    AuditEvent,
    Bed,
    Hospital,
    OpdQueue,
    OpdToken,
    StaffProfile,
    Ward,
)


@admin.register(Hospital)
class HospitalAdmin(admin.ModelAdmin):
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
class WardAdmin(admin.ModelAdmin):
    list_display = ('name', 'ward_type', 'hospital')
    list_filter = ('ward_type', 'hospital')
    search_fields = ('name', 'hospital__name', 'hospital__code')
    list_select_related = ('hospital',)
    readonly_fields = ('id',)


@admin.register(Bed)
class BedAdmin(admin.ModelAdmin):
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


@admin.register(StaffProfile)
class StaffProfileAdmin(admin.ModelAdmin):
    list_display = ('user', 'role', 'hospital', 'updated_at')
    list_filter = ('role', 'hospital')
    search_fields = ('user__username', 'user__email', 'hospital__name', 'hospital__code')
    list_select_related = ('user', 'hospital')
    readonly_fields = ('created_at', 'updated_at')


@admin.register(Admission)
class AdmissionAdmin(admin.ModelAdmin):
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
class OpdQueueAdmin(admin.ModelAdmin):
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
class OpdTokenAdmin(admin.ModelAdmin):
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
