from django.contrib.auth import get_user_model
from rest_framework_simplejwt.exceptions import InvalidToken
from rest_framework_simplejwt.serializers import (
    TokenObtainPairSerializer,
    TokenRefreshSerializer,
)
from rest_framework_simplejwt.settings import api_settings

from .services import AccessProfileError, resolve_user_access_profile


class CareGridTokenObtainPairSerializer(TokenObtainPairSerializer):
    """Issue JWT access/refresh tokens only after fail-closed profile resolution."""

    @classmethod
    def get_token(cls, user):
        resolved = resolve_user_access_profile(user)
        token = super().get_token(user)
        token['username'] = user.username
        token['role'] = resolved.role
        token['hospital_code'] = (
            resolved.hospital.code if resolved.hospital is not None else None
        )
        return token

    def validate(self, attrs):
        # Validate credentials first (raises AuthenticationFailed if wrong password/inactive).
        # Note: Django's ModelBackend rejects inactive users before get_token runs, so we
        # also explicitly resolve profile before issuing tokens.
        data = super(TokenObtainPairSerializer, self).validate(attrs)
        resolved = resolve_user_access_profile(self.user)
        self.resolved_profile = resolved

        refresh = self.get_token(self.user)
        data['refresh'] = str(refresh)
        data['access'] = str(refresh.access_token)
        return data


class CareGridTokenRefreshSerializer(TokenRefreshSerializer):
    """Re-check user active state and access profile integrity on every token refresh."""

    def validate(self, attrs):
        refresh = self.token_class(attrs['refresh'])
        user_id = refresh.get(api_settings.USER_ID_CLAIM)
        user_model = get_user_model()
        user = user_model.objects.filter(**{api_settings.USER_ID_FIELD: user_id}).first()
        if user is None:
            raise InvalidToken('No active account found for this refresh token.')

        # Raises AccessProfileError for disabled, missing, or conflicting profiles.
        resolved = resolve_user_access_profile(user)

        access = refresh.access_token
        access['username'] = user.username
        access['role'] = resolved.role
        access['hospital_code'] = (
            resolved.hospital.code if resolved.hospital is not None else None
        )
        data = {'access': str(access)}
        if api_settings.ROTATE_REFRESH_TOKENS:
            if api_settings.BLACKLIST_AFTER_ROTATION:
                try:
                    refresh.blacklist()
                except AttributeError:
                    pass
            refresh.set_jti()
            refresh.set_exp()
            refresh.set_iat()
            data['refresh'] = str(refresh)
        return data
