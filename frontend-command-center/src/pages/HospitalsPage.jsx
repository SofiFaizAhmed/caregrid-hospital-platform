import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { useLocation, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import HospitalDirectory from '../components/HospitalDirectory.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'
import { normalizeCityName } from '../utils/cityHospitalFeed.js'
import {
  directory,
  findHospitals,
  getAmbiguousDirectoryChoices,
  getBackendCityName,
  resolveCanonicalCityId,
} from '../utils/hospitalDirectory.js'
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
  shouldRestoreTrackerFocus,
} from '../utils/opdTrackerToggle.js'

function HospitalsPage({ signedIn = false }) {
  const { pathname, search, hash, key: locationKey } = useLocation()
  const navigate = useNavigate()
  const { sessionId, user } = useSelector((state) => state.auth)
  const savedCity = signedIn ? normalizeCityName(user?.savedCity || '') : ''

  // Clear entire in-memory filter Map on every sign-in, sign-out, or account switch.
  // Idempotent within the same session so React StrictMode double-renders stay safe.
  syncFilterStoreAuth(sharedHospitalFilterStore, {
    sessionId,
    username: user?.username,
    signedIn,
  })

  // StrictMode-safe: writes seeded entry into Map before clearing pendingViewFilters.
  const activeFilters = readFiltersForLocationKey(
    sharedHospitalFilterStore,
    locationKey,
    { fallbackCity: savedCity }
  )

  const [, setFilterRevision] = useState(0)
  const isSimulationOpen = new URLSearchParams(search).get('view') === 'simulation'
  const isTrackerOpen = isOpdTrackerHash(hash)
  const focusCitySelector = hash === '#city-selector'

  const citySelectRef = useRef(null)
  const searchInputRef = useRef(null)
  const hasFocusedCityRef = useRef(false)
  const wasTrackerOpenRef = useRef(isTrackerOpen)
  const focusWasInsideTrackerRef = useRef(false)

  const selectedCity = activeFilters.selectedCity
  const searchQuery = activeFilters.searchQuery
  const selectedCityId = resolveCanonicalCityId(selectedCity)
  const isAmbiguous = getAmbiguousDirectoryChoices(selectedCity).length > 0
  const selectValue = selectedCityId || (selectedCity ? selectedCity : '')
  const directoryGroups = findHospitals(selectedCity, searchQuery)
  const directoryCount = directoryGroups.reduce(
    (sum, group) => sum + group.hospitals.length,
    0
  )

  const focusTrackerHeading = useCallback(() => {
    const heading = document.getElementById(OPD_TRACKER_HEADING_ID)
    if (heading) {
      heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      heading.focus({ preventScroll: true })
    }
  }, [])

  const focusCityControl = useCallback(() => {
    citySelectRef.current?.focus({ preventScroll: true })
  }, [])

  const focusSearchControl = useCallback(() => {
    searchInputRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const wasOpen = wasTrackerOpenRef.current
    wasTrackerOpenRef.current = isTrackerOpen

    if (isTrackerOpen) {
      focusTrackerHeading()
      return
    }

    if (
      shouldRestoreTrackerFocus({
        wasOpen,
        isOpen: false,
        activeElement: document.activeElement,
        bodyElement: document.body,
        focusWasInsideTracker: focusWasInsideTrackerRef.current,
      })
    ) {
      focusWasInsideTrackerRef.current = false
      document.getElementById(HEADER_TRACK_OPD_BUTTON_ID)?.focus({
        preventScroll: true,
      })
      return
    }
    focusWasInsideTrackerRef.current = false

    if (focusCitySelector) {
      if (!hasFocusedCityRef.current && citySelectRef.current) {
        hasFocusedCityRef.current = true
        citySelectRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
        citySelectRef.current.focus({ preventScroll: true })
      }
      return
    }
    hasFocusedCityRef.current = false

    if (!hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
      return
    }
    const targetId = hash.replace(/^#/, '')
    document.getElementById(targetId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    })
  }, [hash, isTrackerOpen, focusCitySelector, focusTrackerHeading])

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
    focusSearchControl()
  }

  function handleToggleSimulation() {
    const nextSearch = isSimulationOpen ? '' : '?view=simulation'
    navigateWithFilters({ pathname, search: nextSearch, hash })
  }

  function handleOpenTracker() {
    if (shouldPushOpdTrackerHistory(hash)) {
      navigateWithFilters(buildOpdTrackerOpenTarget({ pathname, search }))
    } else {
      focusTrackerHeading()
    }
  }

  function handleCloseTracker() {
    focusWasInsideTrackerRef.current = true
    navigateWithFilters(buildOpdTrackerCloseTarget({ pathname, search }), {
      replace: true,
    })
  }

  function handleTrackerBlurCapture(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      focusWasInsideTrackerRef.current = false
    }
  }

  return (
    <div className="d-flex flex-column min-vh-100 caregrid-public-page">
      <CareGridHeader
        showGuestAuthLinks={!signedIn}
        showTrackOpd
        showAmbulance={isSimulationOpen}
        onTrackOpdClick={handleOpenTracker}
      />

      <main className="container caregrid-public-container px-3 py-3 py-md-4 flex-grow-1">
        <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
          <h1 className="h4 fw-bold caregrid-navy mb-0 caregrid-page-title">
            Find a hospital
          </h1>
          {signedIn && (
            <span className="small text-secondary text-break">
              Hello, <strong className="caregrid-navy">{user?.username}</strong>
            </span>
          )}
        </div>

        {/* One unified shared search bar (free-text search stays strictly in JS heap memory) */}
        <section className="directory-tools mb-2" aria-label="Search hospitals">
          <div className="row g-2 align-items-end">
            <div className="col-12 col-md-5">
              <label
                className="form-label small fw-semibold caregrid-navy mb-1"
                htmlFor="city-selector"
              >
                City
              </label>
              <select
                ref={citySelectRef}
                id="city-selector"
                className="form-select"
                value={selectValue}
                onChange={(event) => handleSharedCityChange(event.target.value)}
              >
                <option value="">All cities</option>
                {!selectedCityId && selectedCity && (
                  <option value={selectedCity} disabled>
                    {isAmbiguous
                      ? `${selectedCity} (choose a state)`
                      : `${selectedCity} (no directory listings)`}
                  </option>
                )}
                {directory.map((group) => (
                  <option key={group.cityId} value={group.cityId}>
                    {group.city}, {group.state}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-12 col-md-7">
              <label
                className="form-label small fw-semibold caregrid-navy mb-1"
                htmlFor="hospital-search"
              >
                Search hospitals
              </label>
              <input
                ref={searchInputRef}
                id="hospital-search"
                type="search"
                value={searchQuery}
                className="form-control"
                placeholder="Hospital name or neighbourhood"
                onChange={(event) => handleSharedSearchChange(event.target.value)}
              />
            </div>
          </div>

          <div className="d-flex flex-wrap gap-2 align-items-baseline justify-content-between mt-2">
            <span className="small fw-semibold caregrid-navy" role="status">
              {isAmbiguous
                ? 'Choose a state to view directory listings'
                : `${directoryCount} ${
                    directoryCount === 1 ? 'hospital' : 'hospitals'
                  }${
                    directoryGroups.length > 1
                      ? ` across ${directoryGroups.length} cities`
                      : ''
                  }`}
            </span>
            {(searchQuery || selectedCity) && (
              <button
                type="button"
                className="btn btn-link btn-sm caregrid-teal-link p-0 fw-semibold"
                onClick={handleClearSharedFilters}
              >
                Clear filters
              </button>
            )}
          </div>
        </section>

        {isTrackerOpen && (
          <div
            onFocusCapture={() => {
              focusWasInsideTrackerRef.current = true
            }}
            onBlurCapture={handleTrackerBlurCapture}
          >
            <OpdTokenTracker
              key={`tracker-${sessionId}`}
              onClose={handleCloseTracker}
            />
          </div>
        )}

        <HospitalDirectory
          key={`dir-${sessionId}`}
          savedCity={savedCity}
          selectedCity={selectedCity}
          onCityChange={handleSharedCityChange}
          searchQuery={searchQuery}
          onSearchQueryChange={handleSharedSearchChange}
          onClearFilters={handleClearSharedFilters}
          onFocusCity={focusCityControl}
          onFocusSearch={focusSearchControl}
          hideSearchControls
        />

        {/* Optional collapsible fictional simulation sharing the exact same filters */}
        <section
          className="caregrid-simulation-panel"
          aria-labelledby="simulated-availability-toggle"
        >
          <button
            id="simulated-availability-toggle"
            type="button"
            className="caregrid-simulation-toggle d-flex flex-wrap align-items-center justify-content-between gap-2"
            aria-expanded={isSimulationOpen}
            aria-controls="simulated-availability-panel"
            onClick={handleToggleSimulation}
          >
            <span className="caregrid-flex-text">
              <strong className="d-block">Explore simulated availability</strong>
              <span className="small text-secondary fw-normal">
                Optional fictional beds, OPD waits, and ambulance demo — not real hospital capacity
              </span>
            </span>
            <span className="badge rounded-pill bg-light text-secondary border flex-shrink-0">
              {isSimulationOpen ? 'Hide' : 'Show'}
            </span>
          </button>

          {isSimulationOpen && (
            <div id="simulated-availability-panel" className="px-3 pb-3 pt-2 border-top">
              <p className="alert alert-warning small py-2 px-3 mb-3" role="note">
                <strong>Fictional simulation ·</strong> Simulated bed counts, OPD waits, and ambulance actions — not real hospital capacity.
              </p>
              <CityHospitalBrowser
                key={`sim-${sessionId}`}
                initialCity={savedCity}
                selectedCity={selectedCity}
                onCityChange={handleSharedCityChange}
                searchQuery={searchQuery}
                onSearchQueryChange={handleSharedSearchChange}
                onFocusSearch={focusSearchControl}
                focusCitySelector={focusCitySelector}
                hideSearchControls
              />
            </div>
          )}
        </section>
      </main>
    </div>
  )
}

export default HospitalsPage
