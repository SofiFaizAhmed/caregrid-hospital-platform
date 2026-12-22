from django.urls import path

from .views import (
    CareGridTokenObtainPairView,
    CareGridTokenRefreshView,
    add_ward_beds_view,
    auth_me,
    call_next_token_view,
    city_availability,
    create_admission_view,
    discharge_bed_view,
    healthz,
    hold_bed_view,
    hospital_audit_events,
    hospital_beds,
    hospital_opd_queues,
    hospital_public_visibility_view,
    mark_bed_ready_view,
    public_cities,
    public_token_status,
    queue_tokens_view,
    release_bed_hold_view,
    signup_view,
    update_opd_token_view,
)

urlpatterns = [
    path('healthz', healthz, name='healthz'),
    path('public/cities', public_cities, name='public-cities'),
    path('public/city-availability', city_availability, name='city-availability'),
    path(
        'public/tokens/<str:tracking_code>',
        public_token_status,
        name='public-token-status',
    ),
    path('auth/signup', signup_view, name='auth-signup'),
    path('auth/login', CareGridTokenObtainPairView.as_view(), name='auth-login'),
    path('auth/refresh', CareGridTokenRefreshView.as_view(), name='auth-refresh'),
    path('auth/me', auth_me, name='auth-me'),
    path('hospitals/<str:hospital_code>/beds', hospital_beds, name='hospital-beds'),
    path(
        'hospitals/<str:hospital_code>/wards/<uuid:ward_id>/beds',
        add_ward_beds_view,
        name='ward-add-beds',
    ),
    path('beds/<uuid:bed_id>/hold', hold_bed_view, name='bed-hold'),
    path(
        'beds/<uuid:bed_id>/release-hold',
        release_bed_hold_view,
        name='bed-release-hold',
    ),
    path(
        'beds/<uuid:bed_id>/discharge',
        discharge_bed_view,
        name='bed-discharge',
    ),
    path(
        'beds/<uuid:bed_id>/mark-ready',
        mark_bed_ready_view,
        name='bed-mark-ready',
    ),
    path('admissions', create_admission_view, name='create-admission'),
    path(
        'hospitals/<str:hospital_code>/opd-queues',
        hospital_opd_queues,
        name='hospital-opd-queues',
    ),
    path(
        'opd-queues/<uuid:queue_id>/tokens',
        queue_tokens_view,
        name='queue-tokens',
    ),
    path(
        'opd-queues/<uuid:queue_id>/call-next',
        call_next_token_view,
        name='queue-call-next',
    ),
    path(
        'opd-tokens/<uuid:token_id>',
        update_opd_token_view,
        name='opd-token-update',
    ),
    path(
        'hospitals/<str:hospital_code>/audit-events',
        hospital_audit_events,
        name='hospital-audit-events',
    ),
    path(
        'hospitals/<str:hospital_code>/public-visibility',
        hospital_public_visibility_view,
        name='hospital-public-visibility',
    ),
]
