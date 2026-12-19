from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView

from .views import (
    CareGridTokenObtainPairView,
    auth_me,
    city_availability,
    healthz,
    hospital_beds,
)

urlpatterns = [
    path('healthz', healthz, name='healthz'),
    path('public/city-availability', city_availability, name='city-availability'),
    path('auth/login', CareGridTokenObtainPairView.as_view(), name='auth-login'),
    path('auth/refresh', TokenRefreshView.as_view(), name='auth-refresh'),
    path('auth/me', auth_me, name='auth-me'),
    path('hospitals/<str:hospital_code>/beds', hospital_beds, name='hospital-beds'),
]
