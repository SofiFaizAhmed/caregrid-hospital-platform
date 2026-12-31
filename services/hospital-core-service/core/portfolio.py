"""Keep the hosted fictional workspace separate from the private Mac launcher."""
from django.conf import settings

from .models import Hospital

SITE_PREFIX = 'sample-'


def practice_enabled():
    if settings.HOSTED:
        return settings.HOSTED_PORTFOLIO
    return getattr(settings, 'LOCAL_PORTFOLIO', False)


def active_sites():
    sites = Hospital.objects.filter(is_active=True)
    if settings.HOSTED_PORTFOLIO:
        sites = sites.filter(code__startswith=SITE_PREFIX, practice_vehicles__isnull=False,
                             practice_opd_desks__isnull=False)
    return sites


def site_allowed(site):
    return site.is_active and (not settings.HOSTED_PORTFOLIO or (
        site.code.startswith(SITE_PREFIX) and site.practice_vehicles is not None
        and site.practice_opd_desks is not None
    ))
