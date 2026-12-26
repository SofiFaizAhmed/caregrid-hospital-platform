import re
from dataclasses import dataclass

_MULTI_SPACE_RE = re.compile(r'\s+')
_COMMA_SPACE_RE = re.compile(r'\s*,\s*')
_OPEN_PAREN_SPACE_RE = re.compile(r'\s*\(\s*')
_CLOSE_PAREN_SPACE_RE = re.compile(r'\s*\)\s*')
_NON_ALNUM_RE = re.compile(r'[^a-z0-9]+')


@dataclass(frozen=True)
class CanonicalCity:
    city_id: str
    name: str
    state: str
    aliases: tuple[str, ...]


CANONICAL_CITIES: tuple[CanonicalCity, ...] = (
    CanonicalCity(
        city_id='new-delhi',
        name='New Delhi',
        state='Delhi',
        aliases=(
            'new delhi',
            'new delhi, delhi',
            'new delhi (delhi)',
        ),
    ),
    CanonicalCity(
        city_id='chhatrapati-sambhajinagar-mh',
        name='Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
        state='Maharashtra',
        aliases=(
            'chhatrapati sambhajinagar',
            'chhatrapati sambhajinagar, maharashtra',
            'chhatrapati sambhajinagar (aurangabad), maharashtra',
            'chhatrapati sambhajinagar (aurangabad)',
            'chhatrapati sambhajinagar, mh',
            'chhatrapati sambhajinagar (mh)',
            'aurangabad, maharashtra',
            'aurangabad (mh)',
            'aurangabad, mh',
        ),
    ),
    CanonicalCity(
        city_id='aurangabad-br',
        name='Aurangabad, Bihar',
        state='Bihar',
        aliases=(
            'aurangabad, bihar',
            'aurangabad (br)',
            'aurangabad, br',
        ),
    ),
    CanonicalCity(
        city_id='srinagar-jk',
        name='Srinagar, Jammu and Kashmir',
        state='Jammu and Kashmir',
        aliases=(
            'srinagar',
            'srinagar, jammu and kashmir',
            'srinagar, j&k',
            'srinagar, jk',
            'srinagar (jk)',
        ),
    ),
    CanonicalCity(
        city_id='jammu-jk',
        name='Jammu, Jammu and Kashmir',
        state='Jammu and Kashmir',
        aliases=(
            'jammu',
            'jammu, jammu and kashmir',
            'jammu, j&k',
            'jammu, jk',
            'jammu (jk)',
        ),
    ),
    CanonicalCity(
        city_id='mumbai-mh',
        name='Mumbai, Maharashtra',
        state='Maharashtra',
        aliases=(
            'mumbai',
            'mumbai, maharashtra',
            'mumbai, mh',
            'mumbai (mh)',
        ),
    ),
    CanonicalCity(
        city_id='bengaluru-ka',
        name='Bengaluru, Karnataka',
        state='Karnataka',
        aliases=(
            'bengaluru',
            'bengaluru, karnataka',
            'bengaluru, ka',
            'bengaluru (ka)',
            'bangalore',
            'bangalore, karnataka',
            'bangalore, ka',
            'bangalore (ka)',
        ),
    ),
)

CANONICAL_CITIES_BY_ID: dict[str, CanonicalCity] = {
    entry.city_id: entry for entry in CANONICAL_CITIES
}


def normalize_city_name(raw_city) -> str:
    """Collapse leading, trailing, and repeated internal whitespace."""
    if raw_city is None:
        return ''
    return _MULTI_SPACE_RE.sub(' ', str(raw_city).strip())


def normalize_alias_key(raw_city) -> str:
    """Normalize case and punctuation spacing for deterministic state-aware matching."""
    text = normalize_city_name(raw_city).lower()
    if not text:
        return ''
    text = _COMMA_SPACE_RE.sub(', ', text)
    text = _OPEN_PAREN_SPACE_RE.sub(' (', text)
    text = _CLOSE_PAREN_SPACE_RE.sub(') ', text)
    return _MULTI_SPACE_RE.sub(' ', text).strip()


CANONICAL_CITIES_BY_ALIAS: dict[str, CanonicalCity] = {}
for _city in CANONICAL_CITIES:
    CANONICAL_CITIES_BY_ALIAS[normalize_alias_key(_city.name)] = _city
    for _alias in _city.aliases:
        CANONICAL_CITIES_BY_ALIAS[normalize_alias_key(_alias)] = _city


AMBIGUOUS_CITY_ALIASES: dict[str, tuple[str, ...]] = {
    'aurangabad': ('chhatrapati-sambhajinagar-mh', 'aurangabad-br'),
}


def slugify_city_id(name: str) -> str:
    """Build a stable URL-safe slug for non-canonical custom city names."""
    normalized = normalize_city_name(name).lower()
    slug = _NON_ALNUM_RE.sub('-', normalized).strip('-')
    return slug[:64]


def serialize_canonical_city(entry: CanonicalCity) -> dict:
    return {
        'cityId': entry.city_id,
        'name': entry.name,
        'state': entry.state,
    }


class CityAmbiguousError(Exception):
    """Raised when a city name matches more than one state and requires disambiguation."""

    def __init__(self, query: str, candidate_ids: tuple[str, ...]):
        self.query = normalize_city_name(query)
        self.candidates = [
            serialize_canonical_city(CANONICAL_CITIES_BY_ID[cid])
            for cid in candidate_ids
            if cid in CANONICAL_CITIES_BY_ID
        ]
        names = '; '.join(item['name'] for item in self.candidates)
        message = (
            f"Multiple cities match '{self.query}'. "
            f'Please specify the state: {names}.'
        )
        super().__init__(message)

    def to_payload(self) -> dict:
        return {
            'code': 'CITY_AMBIGUOUS',
            'detail': str(self),
            'candidates': self.candidates,
        }


@dataclass(frozen=True)
class CityResolution:
    kind: str  # 'empty' | 'canonical' | 'custom_name' | 'custom_id'
    city_id: str = ''
    canonical: CanonicalCity | None = None
    normalized_input: str = ''
    alias_keys: tuple[str, ...] = ()


def resolve_city_query(*, raw_city=None, raw_city_id=None) -> CityResolution:
    """Resolve ?cityId= or ?city= into a canonical city, custom filter, or ambiguity error."""
    cleaned_id = normalize_city_name(raw_city_id).lower()
    if cleaned_id:
        canonical = CANONICAL_CITIES_BY_ID.get(cleaned_id)
        if canonical is not None:
            alias_keys = tuple(
                dict.fromkeys(
                    [normalize_alias_key(canonical.name)]
                    + [normalize_alias_key(a) for a in canonical.aliases]
                )
            )
            return CityResolution(
                kind='canonical',
                city_id=canonical.city_id,
                canonical=canonical,
                normalized_input=canonical.name,
                alias_keys=alias_keys,
            )
        return CityResolution(
            kind='custom_id',
            city_id=slugify_city_id(cleaned_id),
            normalized_input=cleaned_id,
        )

    normalized_city = normalize_city_name(raw_city)
    if not normalized_city:
        return CityResolution(kind='empty')

    alias_key = normalize_alias_key(normalized_city)
    if alias_key in AMBIGUOUS_CITY_ALIASES:
        raise CityAmbiguousError(normalized_city, AMBIGUOUS_CITY_ALIASES[alias_key])

    canonical = CANONICAL_CITIES_BY_ALIAS.get(alias_key)
    if canonical is not None:
        alias_keys = tuple(
            dict.fromkeys(
                [normalize_alias_key(canonical.name)]
                + [normalize_alias_key(a) for a in canonical.aliases]
            )
        )
        return CityResolution(
            kind='canonical',
            city_id=canonical.city_id,
            canonical=canonical,
            normalized_input=normalized_city,
            alias_keys=alias_keys,
        )

    return CityResolution(
        kind='custom_name',
        city_id=slugify_city_id(normalized_city),
        normalized_input=normalized_city,
        alias_keys=(alias_key,),
    )


def resolve_city_for_storage(raw_city: str) -> tuple[str, str]:
    """Return (city_id, display_name) for writes, rejecting ambiguous unqualified names."""
    resolution = resolve_city_query(raw_city=raw_city)
    if resolution.kind == 'canonical' and resolution.canonical is not None:
        return resolution.canonical.city_id, resolution.canonical.name
    return resolution.city_id, resolution.normalized_input


def infer_city_id_silent(raw_city: str) -> str:
    """Best-effort non-raising city_id inference for backfills and ORM defaults."""
    normalized = normalize_city_name(raw_city)
    if not normalized:
        return ''
    alias_key = normalize_alias_key(normalized)
    if alias_key in AMBIGUOUS_CITY_ALIASES:
        return ''
    canonical = CANONICAL_CITIES_BY_ALIAS.get(alias_key)
    if canonical is not None:
        return canonical.city_id
    return slugify_city_id(normalized)
