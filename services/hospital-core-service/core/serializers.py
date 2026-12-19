from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

from .permissions import get_staff_profile


class CareGridTokenObtainPairSerializer(TokenObtainPairSerializer):
    """Issue JWT access/refresh tokens enriched with staff RBAC claims."""

    @classmethod
    def get_token(cls, user):
        token = super().get_token(user)
        profile = get_staff_profile(user)

        token['username'] = user.username
        token['role'] = profile.role if profile else None
        token['hospital_code'] = (
            profile.hospital.code
            if profile and profile.hospital_id is not None
            else None
        )
        return token
