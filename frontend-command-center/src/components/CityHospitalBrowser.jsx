import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { RequestButton, TripTracker } from './PracticeAmbulance.jsx'
import { usePracticeTrips } from '../hooks/usePracticeTrips.js'
import { canRequestHostedTrip, hostedPortfolio } from '../utils/practice.js'
import {
  fetchPublicCities,
  fetchPublicCityAvailability,
} from '../services/api.js'
import {
  CITY_POLL_INTERVAL_MS,
  canFetchCityAvailability,
  cityFeedReducer,
  computeCityBedTotals,
  createInitialCityFeedState,
  filterHospitalsByQuery,
  formatFeedTimestamp,
  formatSimulatedCountSummary,
  getCityFeedBadge,
  getHospitalStatusMeta,
  isHospitalPaused,
  normalizeCityName,
} from '../utils/cityHospitalFeed.js'
import { focusControlVisibly } from '../utils/opdTrackerToggle.js'
import {
  getCitySuggestionDismissLabel,
  shouldShowLocationBadge,
  suggestCityFromLocation,
} from '../utils/citySuggestion.js'
import {
  armLocationErrorDismissFocus,
  armLocationToggleFocus,
  consumeLocationToggleFocus,
  createLocationFocusState,
  disarmLocationToggleFocus,
  getLocationDisclosureState,
  toggleLocationControls,
} from '../utils/locationFocus.js'
import {
  annotateAndSortHospitalsByDistance,
  createInitialLocationState,
  formatStraightLineDistance,
  getSampleLocationForCity,
  isLowAccuracyLocation,
  locationReducer,
  mapGeolocationError,
} from '../utils/nearbyDistance.js'

// One tracker per signed-in session, independent of the current city and search.
export function HostedCityBrowser(props) {
  const feed = usePracticeTrips(null)
  return <>
    <TripTracker feed={feed} />
    <CityHospitalBrowser {...props} tripFeed={feed} />
  </>
}

function CityHospitalBrowser({
  tripFeed = null,
  initialCity = '',
  selectedCity: controlledCity,
  onCityChange = null,
  searchQuery: controlledSearchQuery,
  onSearchQueryChange = null,
  onFocusSearch = null,
  focusCitySelector = false,
  hideSearchControls = false,
}) {
  const isCityControlled = controlledCity !== undefined
  const isSearchControlled = controlledSearchQuery !== undefined
  const normalizedInitial = normalizeCityName(
    isCityControlled ? controlledCity : initialCity
  )
  const sessionId = useSelector((state) => state.auth.sessionId)
  const authUsername = useSelector((state) => state.auth.user?.username ?? null)
  const isAuthenticated = useSelector((state) =>
    Boolean(state.auth.accessToken && state.auth.user)
  )
  const authEpochKey = `${sessionId}:${authUsername || ''}:${isAuthenticated ? '1' : '0'}`
  const prevAuthEpochRef = useRef(authEpochKey)

  const [cities, setCities] = useState([])
  const [cityOptions, setCityOptions] = useState([])
  const [citiesLoading, setCitiesLoading] = useState(true)
  const [citiesError, setCitiesError] = useState(null)
  const [internalSearchQuery, setInternalSearchQuery] = useState('')
  const searchQuery = isSearchControlled
    ? controlledSearchQuery
    : internalSearchQuery
  const [showLocationControls, setShowLocationControls] = useState(false)
  const [citySuggestion, setCitySuggestion] = useState(null) // { city, message } | null
  const [suggestionNotice, setSuggestionNotice] = useState('')
  const [locationState, dispatchLocation] = useReducer(
    locationReducer,
    undefined,
    createInitialLocationState
  )
  const { userLocation, isLocating, locationError } = locationState
  const [feed, dispatch] = useReducer(
    cityFeedReducer,
    normalizedInitial,
    createInitialCityFeedState
  )
  const [prevControlledCity, setPrevControlledCity] = useState(normalizedInitial)

  if (isCityControlled && normalizedInitial !== prevControlledCity) {
    setPrevControlledCity(normalizedInitial)
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatch({ type: 'SELECT_CITY', city: normalizedInitial })
  }

  const requestSeqRef = useRef(0)
  const locationRequestSeqRef = useRef(0)
  const activeControllerRef = useRef(null)
  const selectedCityRef = useRef(feed.selectedCity)
  const cityOptionsRef = useRef(cityOptions)
  const isMountedRef = useRef(true)
  const citySelectRef = useRef(null)
  const searchInputRef = useRef(null)
  const hasFocusedCityRef = useRef(false)
  const locationToggleBtnRef = useRef(null)
  const useMyLocationBtnRef = useRef(null)
  const focusLocationToggleRef = useRef(createLocationFocusState())

  useEffect(() => {
    if (!focusCitySelector) {
      hasFocusedCityRef.current = false
      return
    }
    if (!citiesLoading && !hasFocusedCityRef.current && citySelectRef.current) {
      hasFocusedCityRef.current = true
      citySelectRef.current.focus({ preventScroll: true })
    }
  }, [focusCitySelector, citiesLoading])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      focusLocationToggleRef.current = disarmLocationToggleFocus(
        focusLocationToggleRef.current
      )
      locationRequestSeqRef.current += 1
    }
  }, [])

  useEffect(() => {
    cityOptionsRef.current = cityOptions
  }, [cityOptions])

  const nextLocationRequestId = useCallback(() => {
    locationRequestSeqRef.current += 1
    return locationRequestSeqRef.current
  }, [])

  // Invalidate pending geolocation callbacks and clear suggestion/location on auth change.
  useEffect(() => {
    if (prevAuthEpochRef.current === authEpochKey) {
      return
    }
    prevAuthEpochRef.current = authEpochKey
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatchLocation({ type: 'CLEAR', requestId })
  }, [authEpochKey, nextLocationRequestId])

  useEffect(() => {
    selectedCityRef.current = feed.selectedCity
  }, [feed.selectedCity])

  const abortActiveRequest = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort()
      activeControllerRef.current = null
    }
  }, [])

  // Load distinct active cities from Django once on mount.
  useEffect(() => {
    const controller = new AbortController()
    async function loadCities() {
      setCitiesLoading(true)
      setCitiesError(null)
      try {
        const data = await fetchPublicCities({ signal: controller.signal })
        if (!controller.signal.aborted) {
          setCities(data.cities)
          setCityOptions(Array.isArray(data.cityOptions) ? data.cityOptions : [])
        }
      } catch (error) {
        if (error?.name === 'AbortError' || controller.signal.aborted) {
          return
        }
        setCitiesError(
          error instanceof Error
            ? error.message
            : 'Unable to load available cities.'
        )
      } finally {
        if (!controller.signal.aborted) {
          setCitiesLoading(false)
        }
      }
    }
    loadCities()
    return () => controller.abort()
  }, [])

  const fetchSelectedCity = useCallback(
    async (cityToLoad) => {
      const normalized = normalizeCityName(cityToLoad)
      if (!canFetchCityAvailability(normalized)) {
        abortActiveRequest()
        return
      }

      abortActiveRequest()
      const controller = new AbortController()
      activeControllerRef.current = controller
      const requestId = ++requestSeqRef.current

      dispatch({ type: 'REQUEST_START', requestId, city: normalized })

      try {
        const payload = await fetchPublicCityAvailability(normalized, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) {
          return
        }
        dispatch({
          type: 'REQUEST_SUCCESS',
          requestId,
          city: normalized,
          payload,
          fetchedAt: new Date().toISOString(),
        })
      } catch (error) {
        if (error?.name === 'AbortError' || controller.signal.aborted) {
          return
        }
        dispatch({
          type: 'REQUEST_FAILURE',
          requestId,
          city: normalized,
          errorCode: error?.code ?? null,
          candidates: Array.isArray(error?.candidates) ? error.candidates : null,
          errorMessage:
            error instanceof Error
              ? error.message
              : 'Unable to reach live hospital availability right now.',
        })
      } finally {
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null
        }
      }
    },
    [abortActiveRequest]
  )

  useEffect(() => {
    const currentCity = feed.selectedCity
    if (!canFetchCityAvailability(currentCity)) {
      abortActiveRequest()
      return undefined
    }

    let intervalId = null

    function startPolling() {
      if (intervalId !== null) {
        return
      }
      intervalId = window.setInterval(() => {
        if (
          document.visibilityState === 'visible' &&
          canFetchCityAvailability(selectedCityRef.current)
        ) {
          fetchSelectedCity(selectedCityRef.current)
        }
      }, CITY_POLL_INTERVAL_MS)
    }

    function stopPolling() {
      if (intervalId !== null) {
        window.clearInterval(intervalId)
        intervalId = null
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        stopPolling()
      } else if (
        document.visibilityState === 'visible' &&
        canFetchCityAvailability(selectedCityRef.current)
      ) {
        fetchSelectedCity(selectedCityRef.current)
        startPolling()
      }
    }

    fetchSelectedCity(currentCity)
    if (document.visibilityState !== 'hidden') {
      startPolling()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      abortActiveRequest()
    }
  }, [feed.selectedCity, fetchSelectedCity, abortActiveRequest])

  function resolveCityId(cityName) {
    const trimmed = normalizeCityName(cityName).toLowerCase()
    if (!trimmed) {
      return ''
    }
    const found = cityOptionsRef.current.find(
      (item) =>
        item.cityId.toLowerCase() === trimmed ||
        item.name.trim().toLowerCase() === trimmed
    )
    return found ? found.cityId : ''
  }

  function updateSearchQuery(nextQuery) {
    if (isSearchControlled && typeof onSearchQueryChange === 'function') {
      onSearchQueryChange(nextQuery)
    } else {
      setInternalSearchQuery(nextQuery)
    }
  }

  function applyCitySelection(nextCity) {
    abortActiveRequest()
    requestSeqRef.current += 1
    // Reset sample location, clear city suggestion, and cancel any pending GPS lookup.
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    setCitySuggestion(null)
    setSuggestionNotice('')
    if (userLocation?.source === 'sample') {
      dispatchLocation({ type: 'CLEAR', requestId })
    } else {
      dispatchLocation({ type: 'CANCEL_PENDING', requestId })
    }
    const normalized = normalizeCityName(nextCity)
    if (isCityControlled) {
      setPrevControlledCity(normalized)
    }
    if (isCityControlled && typeof onCityChange === 'function') {
      onCityChange(normalized, { clearSearch: false })
    } else {
      updateSearchQuery('')
    }
    selectedCityRef.current = normalized
    dispatch({ type: 'SELECT_CITY', city: normalized })
  }

  // Sync external refs and cancel pending location/fetch work on controlled city changes.
  useEffect(() => {
    if (!isCityControlled) {
      return
    }
    const normalizedTarget = normalizeCityName(controlledCity)
    if (selectedCityRef.current === normalizedTarget) {
      return
    }
    abortActiveRequest()
    requestSeqRef.current += 1
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    dispatchLocation({ type: 'CLEAR', requestId })
    selectedCityRef.current = normalizedTarget
  }, [
    isCityControlled,
    controlledCity,
    abortActiveRequest,
    nextLocationRequestId,
  ])

  function handleCityChange(event) {
    applyCitySelection(event.target.value)
  }

  function handleUseMyLocation() {
    if (isLocating) return
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatchLocation({ type: 'BEGIN_DEVICE', requestId })

    if (
      typeof navigator === 'undefined' ||
      !navigator.geolocation ||
      typeof navigator.geolocation.getCurrentPosition !== 'function'
    ) {
      dispatchLocation({
        type: 'DEVICE_ERROR',
        requestId,
        errorMessage: mapGeolocationError(null),
      })
      return
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!isMountedRef.current || requestId !== locationRequestSeqRef.current) {
          return
        }
        const nextLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyMeters:
            typeof position.coords.accuracy === 'number'
              ? position.coords.accuracy
              : null,
          label: 'Your current location (in-memory only)',
          source: 'device',
        }
        dispatchLocation({
          type: 'DEVICE_SUCCESS',
          requestId,
          location: nextLocation,
        })

        const match = suggestCityFromLocation({
          location: nextLocation,
          cityOptions: cityOptionsRef.current,
          currentCityId: resolveCityId(selectedCityRef.current),
        })
        if (match.status === 'suggested' && match.city) {
          setCitySuggestion({ city: match.city, message: match.message })
          setSuggestionNotice('')
        } else if (match.status !== 'same_city' && match.message) {
          setCitySuggestion(null)
          setSuggestionNotice(match.message)
        } else {
          setCitySuggestion(null)
          setSuggestionNotice('')
        }
      },
      (geoError) => {
        if (!isMountedRef.current || requestId !== locationRequestSeqRef.current) {
          return
        }
        setCitySuggestion(null)
        setSuggestionNotice('')
        dispatchLocation({
          type: 'DEVICE_ERROR',
          requestId,
          errorMessage: mapGeolocationError(geoError),
        })
      },
      {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 60000,
      }
    )
  }

  function handleConfirmSuggestedCity() {
    if (!citySuggestion?.city?.name) {
      return
    }
    const targetName = citySuggestion.city.name
    abortActiveRequest()
    requestSeqRef.current += 1
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    dispatchLocation({ type: 'CANCEL_PENDING', requestId })
    setCitySuggestion(null)
    setSuggestionNotice('')
    if (isCityControlled && typeof onCityChange === 'function') {
      onCityChange(targetName, { clearSearch: false })
    } else {
      updateSearchQuery('')
    }
    selectedCityRef.current = targetName
    // Never modifies user.savedCity — updates only in-memory browsing selection.
    dispatch({ type: 'SELECT_CITY', city: targetName })
  }

  function handleKeepCurrentCity() {
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    dispatchLocation({ type: 'CANCEL_PENDING', requestId })
    setCitySuggestion(null)
    setSuggestionNotice('')
  }

  function handleUseSampleLocation() {
    const sample = getSampleLocationForCity(
      selectedCityRef.current,
      cityOptionsRef.current
    )
    if (!sample) {
      return
    }
    focusLocationToggleRef.current = disarmLocationToggleFocus(
      focusLocationToggleRef.current
    )
    const requestId = nextLocationRequestId()
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatchLocation({ type: 'SELECT_SAMPLE', location: sample, requestId })
  }

  function handleClearLocation() {
    const requestId = nextLocationRequestId()
    focusLocationToggleRef.current = armLocationToggleFocus()
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatchLocation({ type: 'CLEAR', requestId })
  }

  function handleDismissLocationError() {
    const requestId = nextLocationRequestId()
    focusLocationToggleRef.current = armLocationErrorDismissFocus({
      locationPanelExpanded,
    })
    setCitySuggestion(null)
    setSuggestionNotice('')
    dispatchLocation({ type: 'CLEAR', requestId })
  }

  const selectedCity = feed.selectedCity
  const selectedInList =
    selectedCity &&
    cities.some((c) => c.toLowerCase() === selectedCity.toLowerCase())
  const totals = computeCityBedTotals(feed.hospitals)
  const feedBadge = getCityFeedBadge({ status: feed.status, totals })
  const citySampleLocation = getSampleLocationForCity(selectedCity, cityOptions)
  const filteredHospitals = filterHospitalsByQuery(feed.hospitals, searchQuery)
  const visibleHospitals = annotateAndSortHospitalsByDistance(
    filteredHospitals,
    userLocation
  )
  const hasSearchQuery = String(searchQuery ?? '').trim().length > 0
  const simSummary = formatSimulatedCountSummary({
    filteredCount: visibleHospitals.length,
    totalLiveCount: totals.liveCount,
    pausedCount: totals.pausedCount,
    hasSearchQuery,
  })
  const isLocationActive = Boolean(userLocation)
  const showLocationBadge = shouldShowLocationBadge({
    userLocation,
    feedStatus: feed.status,
    visibleHospitalCount: visibleHospitals.length,
  })
  const dismissSuggestionLabel = getCitySuggestionDismissLabel(selectedCity)
  const isLowAccuracy = isLocationActive
    ? isLowAccuracyLocation(userLocation.accuracyMeters)
    : false
  const formattedLastChecked = formatFeedTimestamp(feed.lastFetchedAt)
  const formattedServerUpdated = formatFeedTimestamp(feed.serverUpdatedAt)
  const isStale = feed.status === 'stale'
  const hasForcedLocationOpen =
    isLocationActive ||
    isLocating ||
    Boolean(citySuggestion) ||
    Boolean(suggestionNotice)
  const locationPanelExpanded = showLocationControls || hasForcedLocationOpen
  const locationDisclosure = getLocationDisclosureState({
    showLocationControls,
    hasForcedLocationOpen,
    isLocating,
  })

  useEffect(() => {
    const result = consumeLocationToggleFocus({
      state: focusLocationToggleRef.current,
      hasForcedLocationOpen,
      targetElement: locationToggleBtnRef.current,
      retryElement: useMyLocationBtnRef.current,
    })
    focusLocationToggleRef.current = result.nextState
  }, [hasForcedLocationOpen, locationError])

  return (
    <section aria-labelledby="city-browser-heading">
      <h2 id="city-browser-heading" className="visually-hidden">
        Hospital Availability by City
      </h2>

      {/* Controls & freshness strip */}
      <div className="card border bg-white p-3 mb-3">
        {!hideSearchControls && (
          <>
            <div className="row g-2 align-items-end">
              <div className="col-12 col-md-5">
                <label
                  htmlFor="city-selector"
                  className="form-label small fw-semibold caregrid-navy mb-1"
                >
                  City
                </label>
                <select
                  ref={citySelectRef}
                  id="city-selector"
                  className="form-select"
                  value={selectedCity}
                  onChange={handleCityChange}
                  disabled={citiesLoading}
                >
                  <option value="">
                    {citiesLoading ? 'Loading cities...' : 'Select a city'}
                  </option>
                  {selectedCity && !citiesLoading && !selectedInList && (
                    <option value={selectedCity}>
                      {feed.status === 'ambiguous'
                        ? `${selectedCity} (Choose a state)`
                        : `${selectedCity} (no active hospitals)`}
                    </option>
                  )}
                  {cities.map((cityName) => (
                    <option key={cityName} value={cityName}>
                      {cityName}
                    </option>
                  ))}
                </select>
                {citiesError && (
                  <div className="form-text text-danger">{citiesError}</div>
                )}
              </div>

              <div className="col-12 col-md-7">
                <label
                  htmlFor="city-hospital-search"
                  className="form-label small fw-semibold caregrid-navy mb-1"
                >
                  Search hospitals
                </label>
                <input
                  ref={searchInputRef}
                  id="city-hospital-search"
                  type="search"
                  className="form-control"
                  placeholder="Filter by hospital name or area"
                  value={searchQuery}
                  onChange={(event) => updateSearchQuery(event.target.value)}
                  disabled={!canFetchCityAvailability(selectedCity)}
                />
              </div>
            </div>

            {selectedCity && (
              <div className="small text-secondary mt-2 text-break">
                Selected city:{' '}
                <strong className="caregrid-navy">{selectedCity}</strong>
              </div>
            )}
          </>
        )}

        {hideSearchControls && citiesError && (
          <div className="alert alert-warning small py-2 px-3 mb-2" role="status">
            {citiesError}
          </div>
        )}

        <div
          className={`d-flex flex-wrap align-items-center justify-content-between gap-2${
            hideSearchControls ? '' : ' mt-2 pt-2 border-top'
          }`}
        >
          {hasForcedLocationOpen ? (
            <span
              className="badge rounded-pill bg-info-subtle text-info-emphasis border border-info-subtle small fw-semibold px-2 py-1"
              role="status"
            >
              {locationDisclosure.label}
            </span>
          ) : (
            <button
              ref={locationToggleBtnRef}
              type="button"
              className="btn btn-sm btn-link px-0 text-decoration-none fw-semibold caregrid-teal-link caregrid-action-btn"
              aria-expanded={locationPanelExpanded}
              aria-controls="city-location-controls"
              onClick={() => setShowLocationControls(toggleLocationControls)}
            >
              {locationDisclosure.label}
            </button>
          )}

          <div className="d-flex flex-wrap align-items-center gap-2">
            <span
              className={`badge rounded-pill px-2 py-1 small fw-semibold ${feedBadge.className}`}
              role="status"
            >
              {feedBadge.label}
            </span>
            {canFetchCityAvailability(selectedCity) && (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary fw-semibold px-2 caregrid-action-btn"
                onClick={() => fetchSelectedCity(selectedCity)}
                disabled={feed.isRefreshing || feed.status === 'loading'}
              >
                {feed.isRefreshing ? 'Refreshing...' : 'Refresh'}
              </button>
            )}
          </div>
        </div>

        {/* Keep geolocation errors visible even when Location options is collapsed */}
        {locationError && (
          <div
            className="alert alert-warning small mt-2 mb-0 py-2 px-3 d-flex align-items-start justify-content-between gap-2"
            role="status"
            aria-live="polite"
          >
            <span className="caregrid-flex-text">{locationError}</span>
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary fw-semibold flex-shrink-0"
              onClick={handleDismissLocationError}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Opt-in nearby sorting disclosure (strictly client-side memory) */}
        {locationPanelExpanded && (
          <div id="city-location-controls" className="mt-2 pt-2 border-top">
            <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
              <div className="d-flex flex-wrap align-items-center gap-2">
                <button
                  ref={useMyLocationBtnRef}
                  type="button"
                  className="btn btn-sm btn-outline-primary fw-semibold"
                  onClick={handleUseMyLocation}
                  aria-disabled={isLocating}
                >
                  {isLocating ? 'Requesting location...' : 'Use My Location'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary fw-semibold"
                  onClick={handleUseSampleLocation}
                  disabled={!citySampleLocation}
                >
                  Try Sample Location
                </button>
                {(isLocationActive || isLocating) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger fw-semibold"
                    onClick={handleClearLocation}
                  >
                    {isLocating ? 'Cancel Location' : 'Clear Location'}
                  </button>
                )}
              </div>

              {showLocationBadge && (
                <span
                  className={`badge rounded-pill px-3 py-2 small fw-semibold border text-wrap text-break mw-100 lh-sm ${
                    userLocation.source === 'sample'
                      ? 'bg-info-subtle text-info-emphasis border-info-subtle'
                      : 'bg-primary-subtle text-primary-emphasis border-primary-subtle'
                  }`}
                >
                  {userLocation.source === 'sample'
                    ? userLocation.label || 'Sample location'
                    : 'Sorted by your device location'}
                </span>
              )}
            </div>

            {citySuggestion && (
              <div
                className="alert alert-info small mt-2 mb-0 py-2 px-3 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2"
                role="status"
                aria-live="polite"
              >
                <span>{citySuggestion.message}</span>
                <div className="d-flex flex-wrap gap-2 flex-shrink-0">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary fw-semibold"
                    onClick={handleConfirmSuggestedCity}
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary fw-semibold"
                    onClick={handleKeepCurrentCity}
                  >
                    {dismissSuggestionLabel}
                  </button>
                </div>
              </div>
            )}

            {suggestionNotice && !citySuggestion && (
              <div
                className="alert alert-warning small mt-2 mb-0 py-2 px-3"
                role="status"
              >
                {suggestionNotice}
              </div>
            )}

            {selectedCity && !citySampleLocation && !isLocationActive && (
              <div className="small text-secondary mt-2" role="status">
                No sample location is available for this city yet. You can still
                browse hospitals manually or use your device location.
              </div>
            )}

            {isLocationActive && (
              <div
                className="small text-secondary mt-2"
                role="status"
                aria-live="polite"
              >
                <span>
                  Approximate straight-line distance only — not driving time,
                  clinical suitability, or guaranteed admission. Location stays
                  in your browser memory only.
                </span>
                {isLowAccuracy && (
                  <span className="d-block text-warning-emphasis fw-medium mt-1">
                    Low-accuracy location detected (&gt; 5 km radius). Distances
                    are rough approximations.
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {(formattedLastChecked ||
          formattedServerUpdated ||
          feed.hasLoadedLive) && (
          <div
            className="d-flex flex-wrap column-gap-3 row-gap-1 mt-2 pt-2 border-top small text-secondary"
            aria-live="polite"
          >
            {formattedLastChecked && (
              <span>
                Last checked:{' '}
                <strong className="caregrid-navy">{formattedLastChecked}</strong>
              </span>
            )}
            <span>
              Hospital data updated:{' '}
              <strong className="caregrid-navy">
                {formattedServerUpdated || 'No recent hospital updates'}
              </strong>
            </span>
          </div>
        )}
      </div>

      {/* Honest status alerts */}
      {isStale && (
        <div className="alert alert-warning mb-3 small" role="alert">
          <strong className="d-block">
            Stale Data — Unable to reach server
          </strong>
          <span>
            Showing the last known snapshot for{' '}
            <strong>{selectedCity}</strong> while auto-retry continues.
            {feed.errorMessage ? ` (${feed.errorMessage})` : ''}
          </span>
        </div>
      )}

      {feed.status === 'ambiguous' && (
        <div className="alert alert-warning mb-3 small" role="alert">
          <strong className="d-block mb-1">
            Multiple cities match &ldquo;{selectedCity}&rdquo;
          </strong>
          <p className="mb-2">
            {feed.errorMessage ||
              'Please select the state so CareGrid shows the right hospitals.'}
          </p>
          <div className="d-flex flex-wrap gap-2">
            {feed.ambiguousCandidates.map((candidate) => (
              <button
                key={candidate.cityId}
                type="button"
                className="btn btn-sm btn-warning fw-semibold"
                onClick={() => {
                  abortActiveRequest()
                  requestSeqRef.current += 1
                  focusLocationToggleRef.current = disarmLocationToggleFocus(
                    focusLocationToggleRef.current
                  )
                  const requestId = nextLocationRequestId()
                  setCitySuggestion(null)
                  setSuggestionNotice('')
                  dispatchLocation({ type: 'CLEAR', requestId })
                  if (isCityControlled && typeof onCityChange === 'function') {
                    onCityChange(candidate.name, { clearSearch: false })
                  } else {
                    updateSearchQuery('')
                  }
                  selectedCityRef.current = candidate.name
                  dispatch({ type: 'SELECT_CITY', city: candidate.name })
                }}
              >
                {candidate.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {feed.status === 'offline' && (
        <div className="alert alert-danger mb-3 small" role="alert">
          <strong className="d-block">
            Simulated bed availability is currently unavailable
          </strong>
          <span>
            Could not load hospitals for <strong>{selectedCity}</strong>. No
            sample counts are substituted automatically.
            {feed.errorMessage ? ` (${feed.errorMessage})` : ''}
          </span>
        </div>
      )}

      {/* Main body states */}
      {feed.status === 'idle' ? (
        <div className="card border bg-white p-3 text-center" role="status">
          <p className="fw-semibold caregrid-navy small mb-1">
            Pick a city in the City selector to view simulated beds
          </p>
          <p className="text-secondary small mb-0">
            Simulated beds are shown per city only. Choose a city above, or open
            Location options if you want to sort by distance.
          </p>
        </div>
      ) : feed.status === 'loading' ? (
        <div
          className="card border bg-white p-4 text-center"
          role="status"
          aria-live="polite"
        >
          <div className="spinner-border text-primary mb-2" aria-hidden="true" />
          <p className="text-secondary small mb-0">
            Loading fictional hospitals for {selectedCity}…
          </p>
        </div>
      ) : feed.status === 'offline' || feed.status === 'ambiguous' ? null : feed.hospitals.length === 0 ? (
        <div className="card border bg-white p-4 text-center" role="status">
          <h3 className="h6 fw-semibold caregrid-navy mb-1">
            0 simulated hospitals in {selectedCity}
          </h3>
          <p className="text-secondary small mb-0">
            CareGrid never substitutes another city automatically. Choose a
            different city from the dropdown to browse simulated hospitals.
          </p>
        </div>
      ) : (
        <>
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2 px-1">
            <span className="small fw-semibold caregrid-navy" role="status">
              {simSummary.matchLabel}
            </span>
            {simSummary.isFiltered && !totals.allPaused && (
              <span className="small text-secondary">
                Bed totals below cover the whole city
              </span>
            )}
          </div>

          {/* Compact pause-safe city-wide totals strip */}
          {totals.allPaused ? (
            <div
              className="alert alert-warning border mb-3 small"
              role="status"
            >
              <strong className="d-block">No hospitals reporting</strong>
              <span>
                All {totals.pausedCount} registered{' '}
                {totals.pausedCount === 1 ? 'hospital' : 'hospitals'} in{' '}
                <strong>{selectedCity}</strong>{' '}
                {totals.pausedCount === 1 ? 'is' : 'are'} currently paused.
                Numeric bed totals are hidden until reporting resumes.
              </span>
            </div>
          ) : (
            <div
              className={`card px-3 py-2 mb-3 bg-light ${
                isStale ? 'border border-warning-subtle' : 'border'
              }`}
              aria-label={`${selectedCity} city-wide simulated bed totals`}
            >
              <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
                <div className="small text-secondary text-break">
                  <strong className="caregrid-navy">{selectedCity}</strong>
                  {' · '}
                  {simSummary.totalsHeading}
                </div>

                <div className="d-flex flex-wrap align-items-center gap-3 small">
                  {[
                    { key: 'icu', label: 'ICU' },
                    { key: 'hdu', label: 'HDU' },
                    { key: 'general', label: 'General' },
                  ].map(({ key, label }) => (
                    <span key={key} className="text-secondary">
                      {label}{' '}
                      <strong className="caregrid-navy">
                        {totals[key].available}/{totals[key].total}
                      </strong>
                    </span>
                  ))}
                  <span className="text-secondary">Available / Total</span>
                </div>
              </div>
            </div>
          )}

          {visibleHospitals.length === 0 ? (
            <div
              className="card border bg-white p-4 text-center"
              role="status"
            >
              <p className="fw-semibold caregrid-navy mb-1">
                0 simulated hospitals matching &ldquo;{searchQuery}&rdquo;
              </p>
              <p className="small text-secondary mb-2">
                Try a shorter hospital name or clear the search to see all simulated
                hospitals in {selectedCity}.
              </p>
              <div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary fw-semibold caregrid-action-btn"
                  onClick={() => {
                    updateSearchQuery('')
                    if (typeof onFocusSearch === 'function') {
                      onFocusSearch()
                    } else {
                      focusControlVisibly(searchInputRef.current)
                    }
                  }}
                >
                  Clear search
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`card ${
                isStale ? 'border border-warning-subtle' : 'border'
              }`}
            >
              {/* Desktop aligned column header */}
              <div className="d-none d-md-flex align-items-center justify-content-between gap-3 px-3 py-2 bg-light border-bottom small fw-semibold text-secondary">
                <span>Hospital</span>
                <div className="caregrid-bed-grid text-center">
                  <span>ICU</span>
                  <span>HDU</span>
                  <span>General</span>
                </div>
              </div>
              <div className="d-none d-md-flex justify-content-end px-3 py-1 bg-white border-bottom small text-secondary">
                <div className="caregrid-bed-grid text-center">
                  <span className="small">Available / Total</span>
                  <span className="small">Available / Total</span>
                  <span className="small">Available / Total</span>
                </div>
              </div>

              <ul className="list-group list-group-flush mb-0">
                {visibleHospitals.map((hospital) => {
                  const paused = isHospitalPaused(hospital)
                  const badge = getHospitalStatusMeta(hospital)

                  return (
                    <li
                      key={hospital.id}
                      className={`list-group-item p-3 ${
                        paused ? 'bg-warning-subtle bg-opacity-25' : ''
                      }`}
                    >
                      <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2 gap-md-3">
                        <div className="flex-grow-1 text-start caregrid-flex-text">
                          <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
                            <h3 className="h6 fw-bold caregrid-navy mb-0 caregrid-hospital-name">
                              {hospital.name}
                            </h3>
                            <span
                              className={`badge rounded-pill ${badge.badgeClass}`}
                            >
                              {badge.label}
                            </span>
                            {isStale && (
                              <span className="badge rounded-pill bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle">
                                Stale
                              </span>
                            )}
                          </div>

                          <div className="small text-secondary d-flex flex-wrap align-items-center column-gap-2 row-gap-1">
                            <span>{hospital.area}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {paused
                                ? 'Paused feed'
                                : `Avg OPD wait: ${hospital.avgOpdWaitMins} mins`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{tripFeed && !paused && hospital.practiceDesks
                              ? `OPD desks · ${hospital.practiceDesks}` : 'Contact unavailable'}</span>
                          </div>

                          {hostedPortfolio && tripFeed && canRequestHostedTrip(hospital, isStale) &&
                            <RequestButton site={hospital} feed={tripFeed} />}

                          {isLocationActive && (
                            <div
                              className={`small fw-semibold mt-1 ${
                                hospital.computedDistanceKm !== null
                                  ? 'caregrid-teal-link'
                                  : 'text-secondary'
                              }`}
                            >
                              {hospital.computedDistanceKm !== null
                                ? formatStraightLineDistance(
                                    hospital.computedDistanceKm
                                  )
                                : 'Distance unavailable (no coordinates)'}
                            </div>
                          )}

                          {paused && (
                            <div
                              className="alert alert-warning mt-2 mb-0 py-1 px-2 small"
                              role="status"
                            >
                              <strong>Bed counts hidden while paused:</strong>{' '}
                              {hospital.publicNotice ||
                                'Availability temporarily paused — please contact the hospital directly.'}
                            </div>
                          )}
                        </div>

                        <div className="flex-shrink-0">
                          <div className="d-md-none small text-secondary fw-semibold mb-1">
                            Available / Total
                          </div>
                          <div className="caregrid-bed-grid text-center">
                            {[
                              { key: 'icu', label: 'ICU' },
                              { key: 'hdu', label: 'HDU' },
                              { key: 'general', label: 'General' },
                            ].map(({ key, label }) => (
                              <div key={key} className="caregrid-bed-cell">
                                <div className="d-md-none small text-secondary">
                                  {label}
                                </div>
                                <div
                                  className={`fw-bold small ${
                                    paused ? 'text-secondary' : 'caregrid-navy'
                                  }`}
                                >
                                  {paused
                                    ? '—'
                                    : `${hospital.beds?.[key]?.available ?? '—'} / ${hospital.beds?.[key]?.total ?? '—'}`}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  )
}

export default CityHospitalBrowser
