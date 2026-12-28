export const CITY_POLL_INTERVAL_MS = 15_000

/**
 * Trim and collapse repeated internal whitespace in a city name.
 */
export function normalizeCityName(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw.trim().replace(/\s+/g, ' ')
}

/**
 * Guard preventing blank or whitespace-only ?city= requests.
 */
export function canFetchCityAvailability(city) {
  return normalizeCityName(city).length > 0
}

function cityKey(raw) {
  return normalizeCityName(raw).toLowerCase()
}

export function isHospitalPaused(hospital) {
  return Boolean(
    hospital?.publicStatusPaused === true || hospital?.status === 'PAUSED'
  )
}

const KNOWN_STATUS_META = {
  PAUSED: {
    key: 'PAUSED',
    label: 'Availability Paused',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
    isPaused: true,
  },
  NORMAL: {
    key: 'NORMAL',
    label: 'Normal',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    dotClass: 'bg-success',
    isPaused: false,
  },
  LIMITED: {
    key: 'LIMITED',
    label: 'Limited',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
    isPaused: false,
  },
  BUSY: {
    key: 'BUSY',
    label: 'Busy',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
    isPaused: false,
  },
  HIGH_LOAD: {
    key: 'HIGH_LOAD',
    label: 'High Load',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
    isPaused: false,
  },
  CRITICAL: {
    key: 'CRITICAL',
    label: 'Critical',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    dotClass: 'bg-danger',
    isPaused: false,
  },
  DIVERSION: {
    key: 'DIVERSION',
    label: 'Diversion',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    dotClass: 'bg-danger',
    isPaused: false,
  },
}

const UNKNOWN_STATUS_META = {
  key: 'UNKNOWN',
  label: 'Status Unknown',
  badgeClass:
    'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
  dotClass: 'bg-secondary',
  isPaused: false,
}

/**
 * Shared hospital status badge metadata for CityOverview and CityHospitalBrowser.
 * Never defaults unrecognized or missing statuses to green "Normal".
 */
export function getHospitalStatusMeta(hospital) {
  if (isHospitalPaused(hospital)) {
    return KNOWN_STATUS_META.PAUSED
  }
  const normalized = String(hospital?.status ?? '').trim().toUpperCase()
  return KNOWN_STATUS_META[normalized] || UNKNOWN_STATUS_META
}

/**
 * Pause-safe bed totals aggregator (zero NaNs).
 * Excludes paused hospitals and null/non-finite bed counts.
 */
export function computeCityBedTotals(hospitals = []) {
  const list = Array.isArray(hospitals) ? hospitals : []
  let liveCount = 0
  let pausedCount = 0

  const totals = {
    icu: { available: 0, total: 0 },
    hdu: { available: 0, total: 0 },
    general: { available: 0, total: 0 },
  }

  for (const hospital of list) {
    if (isHospitalPaused(hospital)) {
      pausedCount += 1
      continue
    }

    liveCount += 1

    for (const key of ['icu', 'hdu', 'general']) {
      const category = hospital?.beds?.[key]
      if (category?.available == null || category?.total == null) {
        continue
      }
      const available = Number(category.available)
      const total = Number(category.total)
      if (!Number.isFinite(available) || !Number.isFinite(total)) {
        continue
      }
      totals[key].available += available
      totals[key].total += total
    }
  }

  return {
    isEmpty: list.length === 0,
    allPaused: list.length > 0 && liveCount === 0,
    liveCount,
    pausedCount,
    icu: totals.icu,
    hdu: totals.hdu,
    general: totals.general,
  }
}

export function filterHospitalsByQuery(hospitals = [], query = '') {
  const list = Array.isArray(hospitals) ? hospitals : []
  const normalized = String(query ?? '').trim().toLowerCase()
  if (!normalized) {
    return list
  }
  return list.filter((hospital) => {
    const name = String(hospital?.name ?? '').toLowerCase()
    const area = String(hospital?.area ?? '').toLowerCase()
    const city = String(hospital?.city ?? '').toLowerCase()
    return (
      name.includes(normalized) ||
      area.includes(normalized) ||
      city.includes(normalized)
    )
  })
}

/**
 * Group hospitals by normalized city so bed totals never mix across cities.
 * Rows lacking a city field are grouped under 'Unspecified' rather than guessed.
 */
export function groupAndSummarizeByCity(hospitals = []) {
  const list = Array.isArray(hospitals) ? hospitals : []
  const groupsMap = new Map()

  for (const hospital of list) {
    const normalized = normalizeCityName(hospital?.city) || 'Unspecified'
    const key = normalized.toLowerCase()
    if (!groupsMap.has(key)) {
      groupsMap.set(key, { city: normalized, hospitals: [] })
    }
    groupsMap.get(key).hospitals.push(hospital)
  }

  return [...groupsMap.values()]
    .sort((a, b) => {
      if (a.city === 'Unspecified' && b.city !== 'Unspecified') {
        return 1
      }
      if (b.city === 'Unspecified' && a.city !== 'Unspecified') {
        return -1
      }
      return a.city.localeCompare(b.city)
    })
    .map((group) => ({
      city: group.city,
      hospitals: group.hospitals,
      totals: computeCityBedTotals(group.hospitals),
    }))
}

export function createInitialCityFeedState(city = '') {
  const normalized = normalizeCityName(city)
  return {
    selectedCity: normalized,
    status: normalized ? 'loading' : 'idle', // 'idle' | 'loading' | 'live' | 'stale' | 'offline' | 'ambiguous'
    hospitals: [],
    ambiguousCandidates: [],
    lastFetchedAt: null,
    serverUpdatedAt: null,
    errorMessage: null,
    isRefreshing: false,
    hasLoadedLive: false,
    requestSeq: 0,
  }
}

export function beginCityFeedRequest(state, { requestId, city }) {
  const normalized = normalizeCityName(city)
  if (!normalized) {
    return {
      ...createInitialCityFeedState(''),
      requestSeq: requestId,
    }
  }

  const isSameCity = cityKey(normalized) === cityKey(state.selectedCity)
  if (!isSameCity) {
    // Clear previous city immediately so wrong-city beds are never shown.
    return {
      selectedCity: normalized,
      status: 'loading',
      hospitals: [],
      ambiguousCandidates: [],
      lastFetchedAt: null,
      serverUpdatedAt: null,
      errorMessage: null,
      isRefreshing: false,
      hasLoadedLive: false,
      requestSeq: requestId,
    }
  }

  return {
    ...state,
    selectedCity: normalized,
    requestSeq: requestId,
    status: state.hasLoadedLive ? state.status : 'loading',
    isRefreshing:
      state.hasLoadedLive ||
      state.status === 'stale' ||
      state.status === 'offline',
  }
}

export function applyCityFeedSuccess(
  state,
  { requestId, city, payload, fetchedAt }
) {
  if (
    requestId !== state.requestSeq ||
    cityKey(city) !== cityKey(state.selectedCity)
  ) {
    return state
  }

  return {
    ...state,
    status: 'live',
    hospitals: Array.isArray(payload?.hospitals) ? payload.hospitals : [],
    ambiguousCandidates: [],
    lastFetchedAt: fetchedAt,
    serverUpdatedAt: payload?.updatedAt ?? null,
    errorMessage: null,
    isRefreshing: false,
    hasLoadedLive: true,
  }
}

export function applyCityFeedFailure(
  state,
  { requestId, city, errorMessage, errorCode = null, candidates = null }
) {
  if (
    requestId !== state.requestSeq ||
    cityKey(city) !== cityKey(state.selectedCity)
  ) {
    return state
  }

  const message =
    errorMessage || 'Unable to reach the CareGrid Core API right now.'

  if (
    errorCode === 'CITY_AMBIGUOUS' &&
    Array.isArray(candidates) &&
    candidates.length > 0
  ) {
    return {
      ...state,
      status: 'ambiguous',
      hospitals: [],
      ambiguousCandidates: candidates,
      serverUpdatedAt: null,
      errorMessage: message,
      isRefreshing: false,
      hasLoadedLive: false,
    }
  }

  if (state.hasLoadedLive) {
    return {
      ...state,
      status: 'stale',
      errorMessage: message,
      isRefreshing: false,
    }
  }

  return {
    ...state,
    status: 'offline',
    hospitals: [],
    ambiguousCandidates: [],
    errorMessage: message,
    isRefreshing: false,
  }
}

export function cityFeedReducer(state, action) {
  switch (action.type) {
    case 'SELECT_CITY':
      return createInitialCityFeedState(action.city)
    case 'REQUEST_START':
      return beginCityFeedRequest(state, action)
    case 'REQUEST_SUCCESS':
      return applyCityFeedSuccess(state, action)
    case 'REQUEST_FAILURE':
      return applyCityFeedFailure(state, action)
    default:
      return state
  }
}

export function getCityFeedBadge({ status, totals } = {}) {
  if (status === 'idle') {
    return {
      label: 'Select a city',
      className:
        'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    }
  }
  if (status === 'loading') {
    return {
      label: 'Loading...',
      className:
        'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    }
  }
  if (status === 'ambiguous') {
    return {
      label: 'Choose a state',
      className:
        'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    }
  }
  if (status === 'stale') {
    return {
      label: 'Stale Data — Retrying',
      className:
        'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    }
  }
  if (status === 'offline') {
    return {
      label: 'Offline — API Unavailable',
      className:
        'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    }
  }
  if (totals?.allPaused) {
    return {
      label: 'All hospitals paused',
      className:
        'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    }
  }
  if (totals?.isEmpty) {
    return {
      label: 'No hospitals reporting',
      className:
        'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    }
  }
  return {
    label: 'Simulation · Updates every 15s',
    className:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
  }
}

export function formatFeedTimestamp(isoString) {
  if (!isoString) {
    return null
  }
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })
}

/**
 * Format simulated hospital counts clearly, keeping filtered search matches
 * explicitly separate from city-wide simulated bed totals.
 */
export function formatSimulatedCountSummary({
  filteredCount = 0,
  totalLiveCount = 0,
  pausedCount = 0,
  hasSearchQuery = false,
} = {}) {
  const safeFiltered =
    Number.isFinite(filteredCount) && filteredCount >= 0 ? filteredCount : 0
  const safeLive =
    Number.isFinite(totalLiveCount) && totalLiveCount >= 0 ? totalLiveCount : 0
  const safePaused =
    Number.isFinite(pausedCount) && pausedCount >= 0 ? pausedCount : 0
  const unit = (n) => (n === 1 ? 'simulated hospital' : 'simulated hospitals')

  return {
    matchLabel: hasSearchQuery
      ? `${safeFiltered} ${unit(safeFiltered)} matching your search`
      : `${safeFiltered} ${unit(safeFiltered)}`,
    isFiltered: Boolean(hasSearchQuery),
    totalsHeading:
      safePaused > 0
        ? `City-wide simulated bed totals (${safeLive} reporting · ${safePaused} paused, excluded)`
        : `City-wide simulated bed totals (${safeLive} ${unit(safeLive)})`,
  }
}
