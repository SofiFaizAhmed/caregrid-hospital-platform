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
    status: normalized ? 'loading' : 'idle', // 'idle' | 'loading' | 'live' | 'stale' | 'offline'
    hospitals: [],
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
    lastFetchedAt: fetchedAt,
    serverUpdatedAt: payload?.updatedAt ?? null,
    errorMessage: null,
    isRefreshing: false,
    hasLoadedLive: true,
  }
}

export function applyCityFeedFailure(
  state,
  { requestId, city, errorMessage }
) {
  if (
    requestId !== state.requestSeq ||
    cityKey(city) !== cityKey(state.selectedCity)
  ) {
    return state
  }

  const message =
    errorMessage || 'Unable to reach the CareGrid Core API right now.'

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
