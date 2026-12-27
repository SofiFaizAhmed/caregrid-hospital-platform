const EARTH_RADIUS_KM = 6371

export const SAMPLE_DEMO_LOCATION = {
  latitude: 28.6139,
  longitude: 77.209,
  accuracyMeters: null,
  label: 'Sample Demo Location (Central New Delhi)',
  source: 'sample',
  cityId: 'new-delhi',
}

export const SAMPLE_DEMO_LOCATION_CSN_MH = {
  latitude: 19.8762,
  longitude: 75.3433,
  accuracyMeters: null,
  label: 'Sample Demo Location (Central Chhatrapati Sambhajinagar)',
  source: 'sample',
  cityId: 'chhatrapati-sambhajinagar-mh',
}

/**
 * Fictional sample demo points keyed strictly by canonical backend cityId
 * (no duplicated alias tables in React).
 */
export const SAMPLE_DEMO_LOCATIONS_BY_CITY_ID = Object.freeze({
  'new-delhi': SAMPLE_DEMO_LOCATION,
  'chhatrapati-sambhajinagar-mh': SAMPLE_DEMO_LOCATION_CSN_MH,
  'srinagar-jk': {
    latitude: 34.0837,
    longitude: 74.7974,
    accuracyMeters: null,
    label: 'Sample Demo Location (Central Srinagar)',
    source: 'sample',
    cityId: 'srinagar-jk',
  },
  'jammu-jk': {
    latitude: 32.7266,
    longitude: 74.857,
    accuracyMeters: null,
    label: 'Sample Demo Location (Central Jammu)',
    source: 'sample',
    cityId: 'jammu-jk',
  },
  'mumbai-mh': {
    latitude: 19.076,
    longitude: 72.8777,
    accuracyMeters: null,
    label: 'Sample Demo Location (Central Mumbai)',
    source: 'sample',
    cityId: 'mumbai-mh',
  },
  'bengaluru-ka': {
    latitude: 12.9716,
    longitude: 77.5946,
    accuracyMeters: null,
    label: 'Sample Demo Location (Central Bengaluru)',
    source: 'sample',
    cityId: 'bengaluru-ka',
  },
})

export function getSampleLocationForCityId(cityId) {
  if (typeof cityId !== 'string') {
    return null
  }
  const key = cityId.trim().toLowerCase()
  if (!key) {
    return null
  }
  return SAMPLE_DEMO_LOCATIONS_BY_CITY_ID[key] ?? null
}

/**
 * Look up a fictional sample demo point by canonical cityId, or by matching
 * an exact canonical display name from the backend's `cityOptions` array.
 * Returns null for unsupported or unknown cities (never falls back to Delhi).
 */
export function getSampleLocationForCity(cityOrCityId, cityOptions = []) {
  if (typeof cityOrCityId !== 'string') {
    return null
  }
  const trimmed = cityOrCityId.trim()
  if (!trimmed) {
    return null
  }

  const direct = getSampleLocationForCityId(trimmed)
  if (direct) {
    return direct
  }

  const lower = trimmed.toLowerCase()
  if (Array.isArray(cityOptions)) {
    const matchedOption = cityOptions.find(
      (item) =>
        item &&
        typeof item.cityId === 'string' &&
        typeof item.name === 'string' &&
        item.name.trim().toLowerCase() === lower
    )
    if (matchedOption) {
      return getSampleLocationForCityId(matchedOption.cityId)
    }
  }

  return null
}

/**
 * Returns true only when both latitude and longitude are finite numbers
 * within valid geographic bounds (-90..90, -180..180).
 */
export function hasValidCoordinates(latitude, longitude) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    return false
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return false
  }
  return (
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  )
}

function toRadians(degrees) {
  return (degrees * Math.PI) / 180
}

/**
 * Compute straight-line Haversine distance in kilometers between two points.
 * Returns null if either point is missing or invalid.
 */
export function calculateHaversineKm(origin, target) {
  if (
    !origin ||
    !target ||
    !hasValidCoordinates(origin.latitude, origin.longitude) ||
    !hasValidCoordinates(target.latitude, target.longitude)
  ) {
    return null
  }

  const dLat = toRadians(target.latitude - origin.latitude)
  const dLon = toRadians(target.longitude - origin.longitude)
  const lat1 = toRadians(origin.latitude)
  const lat2 = toRadians(target.latitude)

  const sinHalfLat = Math.sin(dLat / 2)
  const sinHalfLon = Math.sin(dLon / 2)
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon
  const clampedA = Math.min(1, Math.max(0, a))
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA))
  return EARTH_RADIUS_KM * c
}

/**
 * Format straight-line distance cleanly for display.
 */
export function formatStraightLineDistance(km) {
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) {
    return 'Distance unavailable'
  }
  if (km < 0.1) {
    return '< 0.1 km away (approx. straight-line)'
  }
  return `~${km.toFixed(1)} km away (approx. straight-line)`
}

/**
 * Annotate hospitals with Haversine distance computed strictly from
 * (hospital.latitude, hospital.longitude) — NEVER hospital.distanceKm —
 * and sort nearest-first when userLocation is valid.
 */
export function annotateAndSortHospitalsByDistance(
  hospitals = [],
  userLocation = null
) {
  const list = Array.isArray(hospitals) ? hospitals : []
  if (
    !userLocation ||
    !hasValidCoordinates(userLocation.latitude, userLocation.longitude)
  ) {
    return list.map((hospital) => ({
      ...hospital,
      computedDistanceKm: null,
    }))
  }

  const annotated = list.map((hospital, originalIndex) => ({
    ...hospital,
    _originalIndex: originalIndex,
    computedDistanceKm: calculateHaversineKm(userLocation, {
      latitude: hospital?.latitude,
      longitude: hospital?.longitude,
    }),
  }))

  annotated.sort((a, b) => {
    const aHasDist = a.computedDistanceKm !== null
    const bHasDist = b.computedDistanceKm !== null
    if (aHasDist && !bHasDist) {
      return -1
    }
    if (!aHasDist && bHasDist) {
      return 1
    }
    if (aHasDist && bHasDist) {
      if (a.computedDistanceKm !== b.computedDistanceKm) {
        return a.computedDistanceKm - b.computedDistanceKm
      }
    }
    const nameDiff = String(a?.name ?? '').localeCompare(String(b?.name ?? ''))
    if (nameDiff !== 0) {
      return nameDiff
    }
    return a._originalIndex - b._originalIndex
  })

  return annotated.map(({ _originalIndex: _ignored, ...rest }) => rest)
}

/**
 * Map browser GeolocationPositionError codes into calm, clear guidance.
 */
export function mapGeolocationError(error) {
  const code = error?.code
  if (code === 1) {
    return 'Location permission was denied. Manual city selection still works normally — or try the sample demo location.'
  }
  if (code === 2) {
    return 'Your device could not determine a location right now. Manual city selection still works normally — or try the sample demo location.'
  }
  if (code === 3) {
    return 'Location request timed out. Manual city selection still works normally — or try the sample demo location.'
  }
  return 'Browser location is unavailable on this device. Manual city selection still works normally — or try the sample demo location.'
}

/**
 * Flag coarse / low-accuracy browser locations (> 5 km radius).
 */
export function isLowAccuracyLocation(accuracyMeters) {
  return (
    typeof accuracyMeters === 'number' &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 5000
  )
}

export function createInitialLocationState() {
  return {
    userLocation: null,
    isLocating: false,
    locationError: '',
    requestSeq: 0,
  }
}

function resolveNextRequestSeq(state, actionRequestId) {
  if (typeof actionRequestId === 'number' && Number.isFinite(actionRequestId)) {
    if (actionRequestId <= state.requestSeq) {
      return null
    }
    return actionRequestId
  }
  return state.requestSeq + 1
}

export function beginDeviceLocationRequest(state, requestId) {
  const nextSeq = resolveNextRequestSeq(state, requestId)
  if (nextSeq === null) {
    return state
  }
  return {
    ...state,
    isLocating: true,
    locationError: '',
    requestSeq: nextSeq,
  }
}

export function applyDeviceLocationSuccess(state, { requestId, location }) {
  if (requestId !== state.requestSeq) {
    return state
  }
  return {
    ...state,
    userLocation: location,
    isLocating: false,
    locationError: '',
  }
}

export function applyDeviceLocationError(state, { requestId, errorMessage }) {
  if (requestId !== state.requestSeq) {
    return state
  }
  return {
    ...state,
    userLocation: null,
    isLocating: false,
    locationError: errorMessage,
  }
}

export function selectSampleDemoLocation(state, sampleLocation, requestId) {
  const nextSeq = resolveNextRequestSeq(state, requestId)
  if (nextSeq === null) {
    return state
  }
  const resolved =
    sampleLocation === undefined ? SAMPLE_DEMO_LOCATION : sampleLocation
  return {
    ...state,
    userLocation: resolved,
    isLocating: false,
    locationError: '',
    requestSeq: nextSeq,
  }
}

export function clearUserLocation(state, requestId) {
  const nextSeq = resolveNextRequestSeq(state, requestId)
  if (nextSeq === null) {
    return state
  }
  return {
    ...state,
    userLocation: null,
    isLocating: false,
    locationError: '',
    requestSeq: nextSeq,
  }
}

export function cancelPendingLocationRequest(state, requestId) {
  const nextSeq = resolveNextRequestSeq(state, requestId)
  if (nextSeq === null) {
    return state
  }
  return {
    ...state,
    isLocating: false,
    locationError: '',
    requestSeq: nextSeq,
  }
}

export function locationReducer(state, action) {
  switch (action.type) {
    case 'BEGIN_DEVICE':
      return beginDeviceLocationRequest(state, action.requestId)
    case 'DEVICE_SUCCESS':
      return applyDeviceLocationSuccess(state, action)
    case 'DEVICE_ERROR':
      return applyDeviceLocationError(state, action)
    case 'SELECT_SAMPLE':
      return selectSampleDemoLocation(state, action.location, action.requestId)
    case 'CANCEL_PENDING':
      return cancelPendingLocationRequest(state, action.requestId)
    case 'CLEAR':
      return clearUserLocation(state, action.requestId)
    default:
      return state
  }
}
