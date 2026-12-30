"""Initialize a new, dedicated portfolio database. Never import local accounts or receipts."""
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from core.cities import CANONICAL_CITIES_BY_ID
from core.models import Bed, Hospital, OpdQueue, StaffProfile, Ward
from core.portfolio import SITE_PREFIX
from .seed_caregrid import SEED_HOSPITALS, WARD_META
from .seed_maharashtra_demo import MAHARASHTRA_DEMO_HOSPITALS
from .seed_multi_city_demo import MULTI_CITY_DEMO_HOSPITALS


BASE_SITES = [*SEED_HOSPITALS, *MAHARASHTRA_DEMO_HOSPITALS, *MULTI_CITY_DEMO_HOSPITALS]

# Match the stable identifiers in practiceSites.js. The original five Delhi codes
# have no city prefix. Never rename a site or reassign its staff or history.
CATALOGUE = [
    ('blr', 'bengaluru-ka', 7),
    ('csn', 'chhatrapati-sambhajinagar-mh', 8),
    ('jmu', 'jammu-jk', 5),
    ('mum', 'mumbai-mh', 6),
    ('del', 'new-delhi', 7),
    ('sgr', 'srinagar-jk', 7),
]


def _create_site(row):
    users = get_user_model().objects
    city_id = row.get('city_id', 'new-delhi')
    code = SITE_PREFIX + row['code']
    site = Hospital.objects.create(
        code=code, name=row['name'], area=row['area'], city_id=city_id,
        city=CANONICAL_CITIES_BY_ID[city_id].name, distance_km=row['distance_km'],
        latitude=row['latitude'], longitude=row['longitude'], emergency_phone='',
        avg_opd_wait_mins=row['avg_opd_wait_mins'], practice_opd_desks=1, practice_vehicles=2,
    )
    for kind, (available, total) in row['beds'].items():
        label, prefix = WARD_META[kind]
        ward = Ward.objects.create(hospital=site, name=label, ward_type=kind)
        Bed.objects.bulk_create([
            Bed(ward=ward, bed_number=f'{prefix}-{number:03}',
                status=Bed.BedStatus.AVAILABLE if number <= available else Bed.BedStatus.CLEANING)
            for number in range(1, total + 1)
        ])
    OpdQueue.objects.create(hospital=site, code='GEN-OPD', name='General Medicine OPD')
    for title, role in [('nurse', StaffProfile.Role.TRIAGE_NURSE), ('doctor', StaffProfile.Role.DOCTOR)]:
        user = users.create_user(username=f'{title}_{code}', password=None)
        StaffProfile.objects.create(user=user, role=role, hospital=site)


@transaction.atomic
def extend_catalogue():
    """Add missing practice slots to a known rehearsal. Caller holds the startup lock."""
    if not settings.HOSTED or not settings.HOSTED_PORTFOLIO or settings.DEBUG:
        raise CommandError('Only the hosted portfolio can extend its practice catalogue.')
    existing = dict(Hospital.objects.filter(
        code__startswith=SITE_PREFIX, practice_opd_desks__isnull=False,
        practice_vehicles__isnull=False,
    ).values_list('code', 'city_id'))
    for site in BASE_SITES:
        if existing.get(SITE_PREFIX + site['code']) != site.get('city_id', 'new-delhi'):
            raise CommandError('Expected the original rehearsal sites in their assigned cities.')

    added = 0
    index = 0
    for prefix, city_id, count in CATALOGUE:
        stem = 'hosp-' if prefix == 'del' else f'hosp-{prefix}-'
        for number in range(1, count + 1):
            code = f'{stem}{number:03}'
            stored_city = existing.get(SITE_PREFIX + code)
            if stored_city is not None and stored_city != city_id:
                raise CommandError('Practice site belongs to a different city.')
            if stored_city is None:
                _create_site({
                    'code': code, 'city_id': city_id,
                    'name': f'Practice site {prefix.upper()} {number:02}', 'area': 'Practice area',
                    'latitude': None, 'longitude': None, 'distance_km': 0,
                    'avg_opd_wait_mins': 12 + (7 * index) % 30,
                    'beds': {
                        Ward.WardType.ICU: (4 + index % 4, 10),
                        Ward.WardType.HDU: (5 - index % 3, 10),
                        Ward.WardType.GENERAL: (18 + index % 6, 40),
                    },
                })
                added += 1
            index += 1
    return added


class Command(BaseCommand):
    help = 'Initialize an empty hosted portfolio with fictional facilities and locked accounts.'

    @transaction.atomic
    def handle(self, *args, **options):
        if not settings.HOSTED or not settings.HOSTED_PORTFOLIO or settings.DEBUG:
            raise CommandError('Enable the hosted portfolio and disable debug before setup.')
        users = get_user_model().objects
        if users.exists() or Hospital.objects.exists():
            raise CommandError('Use a new, empty database. No accounts or hospitals were changed.')

        cities = set()
        for row in BASE_SITES:
            cities.add(row.get('city_id', 'new-delhi'))
            _create_site(row)
        extend_catalogue()

        for city_id in sorted(cities):
            user = users.create_user(username=f'admin_{city_id}', password=None)
            StaffProfile.objects.create(user=user, role=StaffProfile.Role.CITY_AUTHORITY,
                                        managed_city_id=city_id)
        self.stdout.write(f'Created {len(cities)} cities and {Hospital.objects.count()} fictional hospitals. '
                          'All staff and city accounts are locked.')
