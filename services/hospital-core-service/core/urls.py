from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView

from .views import (
    CareGridTokenObtainPairView,
    auth_me,
    city_availability,
    create_admission_view,
    healthz,
    hold_bed_view,
    hospital_beds,
    public_token_status,
)

urlpatterns = [
    path('healthz', healthz, name='healthz'),
    path('public/city-availability', city_availability, name='city-availability'),
    path(
        'public/tokens/<str:tracking_code>',
        public_token_status,
        name='public-token-status',
    ),
    path('auth/login', CareGridTokenObtainPairView.as_view(), name='auth-login'),
    path('auth/refresh', TokenRefreshView.as_view(), name='auth-refresh'),
    path('auth/me', auth_me, name='auth-me'),
    path('hospitals/<str:hospital_code>/beds', hospital_beds, name='hospital-beds'),
    path('beds/<uuid:bed_id>/hold', hold_bed_view, name='bed-hold'),
    path('admissions', create_admission_view, name='create-admission'),
]
