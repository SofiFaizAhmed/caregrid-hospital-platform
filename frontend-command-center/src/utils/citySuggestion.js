import {
  SAMPLE_DEMO_LOCATIONS_BY_CITY_ID,
  calculateHaversineKm,
  hasValidCoordinates,
} from './nearbyDistance.js'

/**
 * Documented local in-memory city-suggestion thresholds:
 * - MAX_CITY_MATCH_RADIUS_KM (60 km): closest supported city must be within 60 km.
 * - MAX_CITY_ACCURACY_METERS (25,000 m): reject coarse readings (> 25 km radius).
 * - MIN_BOUNDARY_GAP_KM (15 km): gap between 1st and 2nd closest supported cities
 *   must be at least max(15 km, 2 * accuracyKm) so border positions never auto-guess.
 */
export const MAX_CITY_MATCH_RADIUS_KM = 60
export const MAX_CITY_ACCURACY_METERS = 25_000
export const MIN_BOUNDARY_GAP_KM = 15

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function formatSuggestedCityLabel(city) {
  const name = typeof city?.name === 'string' ? city.name.trim() : ''
  const state = typeof city?.state === 'string' ? city.state.trim() : ''
  if (!state) {
    return name
  }
  const statePattern = new RegExp(`(^|[\\s,(])${escapeRegExp(state)}($|[\\s,)])`, 'i')
  if (statePattern.test(name)) {
    return name
  }
  return `${name} (${state})`
}

export function getCitySuggestionDismissLabel(selectedCity) {
  return typeof selectedCity === 'string' && selectedCity.trim()
    ? 'Keep Current City'
    : 'Choose manually'
}

export function shouldShowLocationBadge({
  userLocation,
  feedStatus,
  visibleHospitalCount,
} = {}) {
  if (!userLocation) {
    return false
  }
  if (userLocation.source === 'sample') {
    return true
  }
  return (
    feedStatus !== 'idle' &&
    feedStatus !== 'loading' &&
    feedStatus !== 'offline' &&
    feedStatus !== 'ambiguous' &&
    visibleHospitalCount > 0
  )
}

/**
 * Match coordinates strictly in browser memory against supported canonical cities
 * returned by the backend (`cityOptions`). Never defaults to New Delhi.
 */
export function suggestCityFromLocation({
  location,
  cityOptions = [],
  currentCityId = '',
  anchorsByCityId = SAMPLE_DEMO_LOCATIONS_BY_CITY_ID,
} = {}) {
  if (
    !location ||
    !hasValidCoordinates(location.latitude, location.longitude)
  ) {
    return {
      status: 'invalid',
      city: null,
      message:
        'Could not read valid coordinates from your device. Please choose a city manually from the dropdown.',
    }
  }

  const accuracyMeters =
    typeof location.accuracyMeters === 'number' &&
    Number.isFinite(location.accuracyMeters) &&
    location.accuracyMeters >= 0
      ? location.accuracyMeters
      : 0

  if (accuracyMeters > MAX_CITY_ACCURACY_METERS) {
    return {
      status: 'low_accuracy',
      city: null,
      message:
        'Your device location is too approximate to suggest a city reliably (accuracy worse than 25 km). Please select a city manually.',
    }
  }

  const supported = Array.isArray(cityOptions)
    ? cityOptions
        .filter(
          (item) =>
            item &&
            typeof item.cityId === 'string' &&
            typeof item.name === 'string' &&
            Boolean(anchorsByCityId[item.cityId])
        )
        .map((item) => {
          const anchor = anchorsByCityId[item.cityId]
          return {
            cityId: item.cityId,
            name: item.name,
            state: typeof item.state === 'string' ? item.state : '',
            distanceKm: calculateHaversineKm(location, anchor),
          }
        })
        .filter((item) => typeof item.distanceKm === 'number')
        .sort((a, b) => a.distanceKm - b.distanceKm)
    : []

  if (supported.length === 0) {
    return {
      status: 'unsupported',
      city: null,
      message:
        'No supported demo cities are available to match right now. Please select a city manually.',
    }
  }

  const closest = supported[0]
  if (closest.distanceKm > MAX_CITY_MATCH_RADIUS_KM) {
    return {
      status: 'unsupported',
      city: null,
      message:
        'Your location is outside our currently supported demo cities (more than 60 km from the nearest supported city). Please select a city manually.',
    }
  }

  if (supported.length >= 2) {
    const secondClosest = supported[1]
    const accuracyKm = accuracyMeters / 1000
    const requiredGapKm = Math.max(MIN_BOUNDARY_GAP_KM, 2 * accuracyKm)
    const actualGapKm = secondClosest.distanceKm - closest.distanceKm
    if (actualGapKm < requiredGapKm) {
      return {
        status: 'ambiguous',
        city: null,
        message:
          'Your location is near the boundary between supported cities, so CareGrid cannot pick one reliably. Please choose your city manually.',
      }
    }
  }

  if (
    typeof currentCityId === 'string' &&
    currentCityId.trim().toLowerCase() === closest.cityId.toLowerCase()
  ) {
    return {
      status: 'same_city',
      city: closest,
      message: '',
    }
  }

  return {
    status: 'suggested',
    city: closest,
    message: `Your browser location looks closest to ${formatSuggestedCityLabel(
      closest
    )}. Switch to this city?`,
  }
}
