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
  readFiltersForLocationKey,
  sharedHospitalFilterStore,
  stagePendingViewFilters,
  syncFilterStoreAuth,
  writeFiltersForLocationKey,
} from '../utils/hospitalFilterState.js'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HEADING_ID,
  buildOpdTrackerCloseTarget,
  buildOpdTrackerOpenTarget,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
} from '../utils/opdTrackerToggle.js'

function HospitalsPage({ signedIn = false }) {
  const { pathname, search, hash, key: locationKey } = useLocation()
  const navigate = useNavigate()
  const { sessionId, user } = useSelector((state) => state.auth)
  const savedCity = signedIn ? normalizeCityName(user?.savedCity || '') : ''

  // Clear entire in-memory filter Map on every sign-in, sign-out, or account switch.
  // Safe under React StrictMode because syncFilterStoreAuth is idempotent per auth signature.
  syncFilterStoreAuth(sharedHospitalFilterStore, {
    sessionId,
    username: user?.username,
    signedIn,
  })

  // StrictMode-safe: readFiltersForLocationKey writes into the Map first before clearing pendingViewFilters.
  const activeFilters = readFiltersForLocationKey(
    sharedHospitalFilterStore,
    locationKey,
    { fallbackCity: savedCity }
  )

  const [, setFilterRevision] = useState(0)
  const simulation = new URLSearchParams(search).get('view') === 'simulation'
  const isTrackerOpen = isOpdTrackerHash(hash)
  const focusCitySelector = hash === '#city-selector'
  const returnFocusRef = useRef(false)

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
    stagePendingViewFilters(sharedHospitalFilterStore, activeFilters)
    navigate(target, { replace })
  }

  function handleSharedCityChange(nextCity, { clearSearch = true } = {}) {
    const current = readFiltersForLocationKey(
      sharedHospitalFilterStore,
      locationKey,
      { fallbackCity: savedCity }
    )
    const canonicalCity = getBackendCityName(nextCity)
    writeFiltersForLocationKey(sharedHospitalFilterStore, locationKey, {
      selectedCity: canonicalCity,
      searchQuery: clearSearch ? '' : current.searchQuery,
    })
    setFilterRevision((rev) => rev + 1)
  }

  function handleSharedSearchChange(nextQuery) {
    const current = readFiltersForLocationKey(
      sharedHospitalFilterStore,
      locationKey,
      { fallbackCity: savedCity }
    )
    writeFiltersForLocationKey(sharedHospitalFilterStore, locationKey, {
      selectedCity: current.selectedCity,
      searchQuery: typeof nextQuery === 'string' ? nextQuery : '',
    })
    setFilterRevision((rev) => rev + 1)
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
          <OpdTokenTracker
            key={`tracker-${sessionId}`}
            onClose={handleCloseTracker}
          />
        )}

        {simulation ? (
          <>
            <p className="text-warning-emphasis fw-semibold mb-3" role="note">
              Fictional hospitals, simulated beds and waits. Do not use for medical decisions.
            </p>
            <CityHospitalBrowser
              key={`sim-${sessionId}`}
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
            key={`dir-${sessionId}`}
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
