import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { useLocation, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import HospitalDirectory from '../components/HospitalDirectory.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'
import { normalizeCityName } from '../utils/cityHospitalFeed.js'
import { getBackendCityName } from '../utils/hospitalDirectory.js'
import {
  createHospitalFilterSnapshot,
  flushFilterSnapshotBeforeNavigate,
  getSessionFilterEpochKey,
  patchCurrentHistoryFilters,
  readHospitalFiltersForEpoch,
} from '../utils/hospitalFilterState.js'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HEADING_ID,
  buildOpdTrackerCloseTarget,
  buildOpdTrackerOpenTarget,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
} from '../utils/opdTrackerToggle.js'

const SEARCH_HISTORY_DEBOUNCE_MS = 200

function HospitalsPage({ signedIn = false }) {
  const { pathname, search, hash, key: locationKey, state: locationState } = useLocation()
  const navigate = useNavigate()
  const { sessionId, user } = useSelector((state) => state.auth)
  const savedCity = signedIn ? normalizeCityName(user?.savedCity || '') : ''
  const epochKey = getSessionFilterEpochKey({
    sessionId,
    username: user?.username,
    signedIn,
  })
  const simulation = new URLSearchParams(search).get('view') === 'simulation'
  const isTrackerOpen = isOpdTrackerHash(hash)
  const focusCitySelector = hash === '#city-selector'
  const returnFocusRef = useRef(false)
  const debounceTimerRef = useRef(null)
  const prevEpochRef = useRef(epochKey)
  const prevLocationKeyRef = useRef(locationKey)

  const [filtersState, setFiltersState] = useState(() => {
    const initial = readHospitalFiltersForEpoch({
      locationState,
      currentEpochKey: epochKey,
      fallbackCity: savedCity,
    })
    return {
      epochKey,
      locationKey,
      filters: initial.filters,
    }
  })

  // Derive active filters synchronously during render so epoch switches and Back/Forward
  // never flash stale filters or call setState inside effects.
  let activeFilters = filtersState.filters
  let needsHistoryScrub = false
  let needsHistoryRecord = false

  if (filtersState.epochKey !== epochKey) {
    activeFilters = { selectedCity: savedCity, searchQuery: '' }
    needsHistoryScrub = true
  } else if (filtersState.locationKey !== locationKey) {
    const read = readHospitalFiltersForEpoch({
      locationState,
      currentEpochKey: epochKey,
      fallbackCity: savedCity,
    })
    if (read.isValidForEpoch) {
      activeFilters = read.filters
    } else if (read.hasSnapshot) {
      // Cross-account Browser Back entry: reset and scrub it.
      activeFilters = { selectedCity: savedCity, searchQuery: '' }
      needsHistoryScrub = true
    } else {
      needsHistoryRecord = true
    }
  }

  const latestFiltersRef = useRef(activeFilters)

  const cancelPendingDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      cancelPendingDebounce()
    }
  }, [cancelPendingDebounce])

  // Sync ref, debounce timer, and history entry on epoch or history-key transitions.
  useEffect(() => {
    const epochChanged = prevEpochRef.current !== epochKey
    const locationChanged = prevLocationKeyRef.current !== locationKey
    latestFiltersRef.current = activeFilters

    if (!epochChanged && !locationChanged) {
      return
    }
    prevEpochRef.current = epochKey
    prevLocationKeyRef.current = locationKey
    cancelPendingDebounce()

    if (needsHistoryScrub || needsHistoryRecord) {
      patchCurrentHistoryFilters(
        createHospitalFilterSnapshot({ epochKey, ...activeFilters })
      )
    }
  }, [
    epochKey,
    locationKey,
    activeFilters,
    needsHistoryScrub,
    needsHistoryRecord,
    cancelPendingDebounce,
  ])

  const focusTrackerHeading = useCallback(() => {
    const heading = document.getElementById(OPD_TRACKER_HEADING_ID)
    if (heading) {
      heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      heading.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (isTrackerOpen) {
      focusTrackerHeading()
      return
    }
    if (returnFocusRef.current) {
      returnFocusRef.current = false
      document.getElementById(HEADER_TRACK_OPD_BUTTON_ID)?.focus({
        preventScroll: true,
      })
      return
    }
    if (!hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
      return
    }
    const targetId = hash.replace(/^#/, '')
    const targetElement = document.getElementById(targetId)
    if (targetElement) {
      targetElement.scrollIntoView({
        behavior: 'smooth',
        block: targetId === 'city-selector' ? 'center' : 'start',
      })
    }
  }, [hash, isTrackerOpen, focusTrackerHeading])

  function navigateWithFilters(target, { replace = false } = {}) {
    const nextState = flushFilterSnapshotBeforeNavigate({
      timerRef: debounceTimerRef,
      existingState: locationState,
      snapshot: {
        epochKey,
        ...latestFiltersRef.current,
      },
    })
    navigate(target, { replace, state: nextState })
  }

  function handleSharedCityChange(nextCity, { clearSearch = true } = {}) {
    cancelPendingDebounce()
    const canonicalCity = getBackendCityName(nextCity)
    const nextFilters = {
      selectedCity: canonicalCity,
      searchQuery: clearSearch ? '' : latestFiltersRef.current.searchQuery,
    }
    latestFiltersRef.current = nextFilters
    setFiltersState({ epochKey, locationKey, filters: nextFilters })
    patchCurrentHistoryFilters(
      createHospitalFilterSnapshot({ epochKey, ...nextFilters })
    )
  }

  function handleSharedSearchChange(nextQuery) {
    const safeQuery = typeof nextQuery === 'string' ? nextQuery : ''
    const nextFilters = {
      ...latestFiltersRef.current,
      searchQuery: safeQuery,
    }
    latestFiltersRef.current = nextFilters
    setFiltersState({ epochKey, locationKey, filters: nextFilters })
    cancelPendingDebounce()
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      patchCurrentHistoryFilters(
        createHospitalFilterSnapshot({ epochKey, ...latestFiltersRef.current })
      )
    }, SEARCH_HISTORY_DEBOUNCE_MS)
  }

  function handleClearSharedFilters() {
    handleSharedCityChange('', { clearSearch: true })
  }

  function handleOpenTracker() {
    if (shouldPushOpdTrackerHistory(hash)) {
      navigateWithFilters(buildOpdTrackerOpenTarget({ pathname, search }))
    } else {
      focusTrackerHeading()
    }
  }

  function handleCloseTracker() {
    returnFocusRef.current = true
    navigateWithFilters(buildOpdTrackerCloseTarget({ pathname, search }), {
      replace: true,
    })
  }

  return (
    <div className="d-flex flex-column min-vh-100 caregrid-public-page">
      <CareGridHeader
        showGuestAuthLinks={!signedIn}
        showTrackOpd
        showAmbulance={simulation}
        onTrackOpdClick={handleOpenTracker}
      />

      <main className="container caregrid-public-container px-3 py-3 py-md-4 flex-grow-1">
        <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-3">
          <h1 className="h4 fw-bold caregrid-navy mb-0 caregrid-page-title">
            {simulation ? 'Hospital operations' : 'Find a hospital'}
          </h1>
          {signedIn && <span className="text-break">Hello, <strong>{user?.username}</strong></span>}
        </div>
        <div className="directory-switch" role="group" aria-label="Hospital view">
          <button
            type="button"
            className="btn"
            aria-pressed={!simulation}
            onClick={() => navigateWithFilters(pathname)}
          >
            Directory
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={simulation}
            onClick={() =>
              navigateWithFilters({ pathname, search: '?view=simulation' })
            }
          >
            Simulation
          </button>
        </div>

        {isTrackerOpen && (
          <OpdTokenTracker key={sessionId} onClose={handleCloseTracker} />
        )}

        {simulation ? (
          <>
            <p className="text-warning-emphasis fw-semibold mb-3" role="note">
              Fictional hospitals, simulated beds and waits. Do not use for medical decisions.
            </p>
            <CityHospitalBrowser
              key={sessionId}
              initialCity={savedCity}
              selectedCity={activeFilters.selectedCity}
              onCityChange={handleSharedCityChange}
              searchQuery={activeFilters.searchQuery}
              onSearchQueryChange={handleSharedSearchChange}
              focusCitySelector={focusCitySelector}
            />
          </>
        ) : (
          <HospitalDirectory
            key={sessionId}
            savedCity={savedCity}
            selectedCity={activeFilters.selectedCity}
            onCityChange={handleSharedCityChange}
            searchQuery={activeFilters.searchQuery}
            onSearchQueryChange={handleSharedSearchChange}
            onClearFilters={handleClearSharedFilters}
          />
        )}
      </main>
    </div>
  )
}

export default HospitalsPage
