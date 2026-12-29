"""Single-origin settings for the access-controlled Render rehearsal only."""
import os

from django.core.exceptions import ImproperlyConfigured

host = os.environ.get('RENDER_EXTERNAL_HOSTNAME', '')
if not host or any(c in host for c in '/:@?#'):
    raise ImproperlyConfigured('Set the exact preview hostname.')

os.environ.update(
    CAREGRID_HOSTED='true',
    CAREGRID_HOSTED_PORTFOLIO='true',
    DJANGO_ALLOWED_HOSTS=host,
    CORS_ALLOWED_ORIGINS='https://' + host,
    CSRF_TRUSTED_ORIGINS='https://' + host,
)
from .settings import *  # noqa: E402,F403

PREVIEW_KEY = os.environ.get('CAREGRID_PREVIEW_KEY', '')
if len(PREVIEW_KEY) < 32 or len(set(PREVIEW_KEY)) < 10 or PREVIEW_KEY == SECRET_KEY:
    raise ImproperlyConfigured('Supply an independent random preview key of at least 32 characters.')

PREVIEW_DIST = BASE_DIR / 'dist'
if not (PREVIEW_DIST / 'index.html').is_file():
    raise ImproperlyConfigured('Build the preview frontend first.')
ROOT_URLCONF = 'config.preview'
MIDDLEWARE = [*MIDDLEWARE[:1], 'config.preview.PrivateAccess', *MIDDLEWARE[1:]]
