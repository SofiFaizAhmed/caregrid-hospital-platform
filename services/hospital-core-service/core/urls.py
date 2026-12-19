from django.urls import path

from .views import city_availability, healthz

urlpatterns = [
    path('healthz', healthz, name='healthz'),
    path('public/city-availability', city_availability, name='city-availability'),
]
