import PracticeDirectory from '../components/PracticeDirectory.jsx'
import { hostedPortfolio, localPractice } from '../utils/practice.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser, { HostedCityBrowser } from '../components/CityHospitalBrowser.jsx'
import HospitalDirectory from '../components/HospitalDirectory.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'
import { normalizeCityName } from '../utils/cityHospitalFeed.js'
import {
  directory,
  findHospitals,
  formatDirectoryCountLabel,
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
  focusControlVisibly,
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
  const hostedHome = hostedPortfolio && signedIn
  const AvailabilityBrowser = hostedHome ? HostedCityBrowser : CityHospitalBrowser
  const isSimulationOpen = hostedPortfolio ? hostedHome :
    !localPractice && new URLSearchParams(search).get('view') === 'simulation'
  const isTrackerOpen = isOpdTrackerHash(hash)
  const focusCitySelector = hash === '#city-selector'

  const citySelectRef = useRef(null)
  const searchInputRef = useRef(null)
  const hasFocusedCityRef = useRef(false)
  const wasTrackerOpenRef = useRef(isTrackerOpen)
  const focusWasInsideTrackerRef = useRef(false)
  const focusSimPanelOnOpenRef = useRef(false)

  const selectedCity = activeFilters.selectedCity
  const searchQuery = activeFilters.searchQuery
  const selectedCityId = resolveCanonicalCityId(selectedCity)
  const isAmbiguous = getAmbiguousDirectoryChoices(selectedCity).length > 0
  const selectValue = selectedCityId || (selectedCity ? selectedCity : '')
  const matchedCityOption = directory.find((group) => group.cityId === selectedCityId)
  const selectedCityDisplayLabel = matchedCityOption
    ? `${matchedCityOption.city}, ${matchedCityOption.state}`
    : selectedCity
  const directoryGroups = findHospitals(selectedCity, searchQuery)
  const directoryCount = directoryGroups.reduce(
    (sum, group) => sum + group.hospitals.length,
    0
  )
  const directoryCountLabel = formatDirectoryCountLabel({
    count: directoryCount,
    cityCount: directoryGroups.length,
    isAmbiguous,
  })

  const focusTrackerHeading = useCallback(() => {
    const heading = document.getElementById(OPD_TRACKER_HEADING_ID)
    if (heading) {
      heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      heading.focus({ preventScroll: true })
    }
  }, [])

  const focusCityControl = useCallback(() => {
    focusControlVisibly(citySelectRef.current)
  }, [])

  const focusSearchControl = useCallback(() => {
    focusControlVisibly(searchInputRef.current)
  }, [])

  useEffect(() => {
    if (!isSimulationOpen || !focusSimPanelOnOpenRef.current) {
      return
    }
    focusSimPanelOnOpenRef.current = false
    focusControlVisibly(document.getElementById('simulated-availability-panel'))
  }, [isSimulationOpen])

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
      focusControlVisibly(document.getElementById(HEADER_TRACK_OPD_BUTTON_ID))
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

  function handleSharedCityChange(nextCity, { clearSearch = false } = {}) {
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

  function handleClearSearchOnly() {
    handleSharedSearchChange('')
    focusSearchControl()
  }

  function handleToggleSimulation() {
    const nextSearch = isSimulationOpen ? '' : '?view=simulation'
    navigateWithFilters({ pathname, search: nextSearch, hash })
  }

  function handleExploreSimulationFromEmpty() {
    if (isSimulationOpen) {
      focusControlVisibly(document.getElementById('simulated-availability-panel'))
      return
    }
    focusSimPanelOnOpenRef.current = true
    navigateWithFilters({ pathname, search: '?view=simulation', hash })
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
        showAmbulance={isSimulationOpen && !hostedHome}
        onTrackOpdClick={handleOpenTracker}
      />

      <main className="container caregrid-public-container px-3 py-3 py-md-4 flex-grow-1">
        <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
          <h1 className="h4 fw-bold caregrid-navy mb-0 caregrid-page-title">
            {hostedHome ? 'Practice hospitals' : 'Find a hospital'}
          </h1>
          {signedIn && (
            <span className="small text-secondary text-break">
              Hello, <strong className="caregrid-navy">{user?.username}</strong>
            </span>
          )}
        </div>

        {/* One unified shared search bar (free-text search stays strictly in JS heap memory) */}
        <section className="directory-tools mb-3" aria-label="Search hospitals">
          <div className="row g-2 align-items-start">
            <div className="col-12 col-md-5 caregrid-flex-text">
              <label
                className="form-label small fw-semibold caregrid-navy mb-1"
                htmlFor="city-selector"
              >
                City
              </label>
              <select
                ref={citySelectRef}
                id="city-selector"
                className="form-select w-100"
                value={selectValue}
                onChange={(event) => handleSharedCityChange(event.target.value)}
              >
                <option value="">{hostedHome ? 'Choose a city' : 'All cities'}</option>
                {!selectedCityId && selectedCity && (
                  <option value={selectedCity} disabled>
                    {isAmbiguous
                      ? `${selectedCity} (choose a state)`
                      : `${selectedCity} (no directory listings)`}
                  </option>
                )}
                {directory.map((group) => (
                  <option key={group.cityId} value={group.cityId}>
                    {(localPractice || hostedHome) && group.cityId === 'chhatrapati-sambhajinagar-mh'
                      ? 'Aurangabad, Maharashtra' : `${group.city}, ${group.state}`}
                  </option>
                ))}
              </select>
              {!localPractice && !hostedHome && selectedCityDisplayLabel.length > 28 && (
                <p
                  className="small text-secondary mb-0 mt-1 caregrid-hospital-name d-xl-none"
                  aria-hidden="true"
                >
                  {selectedCityDisplayLabel}
                </p>
              )}
            </div>
            <div className="col-12 col-md-7 caregrid-flex-text">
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

          <div className="d-flex flex-wrap gap-2 align-items-center justify-content-between mt-2 pt-2 border-top">
            <div className="d-flex flex-wrap align-items-center gap-2 caregrid-flex-text">
              <span className="small fw-semibold caregrid-navy" role="status">
                {hostedHome ? 'Fictional hospitals only' : directoryCountLabel}
              </span>
              {(searchQuery || selectedCity) && (
                <button
                  type="button"
                  className="btn btn-link btn-sm caregrid-teal-link p-0 fw-semibold caregrid-action-btn"
                  onClick={handleClearSharedFilters}
                >
                  Clear filters
                </button>
              )}
            </div>

            {hostedPortfolio && (hostedHome || user?.role === 'PUBLIC_USER') && (
              <Link className="btn btn-sm btn-outline-secondary" to={hostedHome ? '/hospitals' : '/home'}>
                {hostedHome ? 'Public directory' : 'Back to practice hospitals'}
              </Link>
            )}
            {!localPractice && !hostedPortfolio && <button
              id="simulated-availability-toggle"
              type="button"
              className="btn btn-sm caregrid-sim-toggle-btn fw-semibold flex-shrink-0"
              aria-expanded={isSimulationOpen}
              aria-controls="simulated-availability-panel"
              onClick={handleToggleSimulation}
            >
              {isSimulationOpen
                ? 'Hide simulated availability'
                : 'Explore simulated availability'}
            </button>}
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

        {/* Expanded simulated availability sits directly below the search card */}
        {isSimulationOpen && (
          <section
            id="simulated-availability-panel"
            tabIndex={-1}
            className="caregrid-simulation-panel p-3"
            aria-label="Simulated hospital availability"
          >
            <p className="alert alert-warning small py-2 px-3 mb-3" role="note">
              {hostedHome ? 'Sample beds, OPD waits and vehicles. No real calls or dispatch.' : (
                <><strong>Fictional simulation ·</strong> Simulated bed counts, OPD waits, and ambulance actions — not real hospital capacity.</>
              )}
            </p>
            <AvailabilityBrowser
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
          </section>
        )}

        {localPractice ? (
          <PracticeDirectory key={`practice-${sessionId}`} groups={directoryGroups}
            cityId={selectedCityId} selectedCity={selectedCity} onCity={handleSharedCityChange}
            clear={handleClearSharedFilters} signedIn={signedIn} />
        ) : !hostedHome && (
          <HospitalDirectory
            key={`dir-${sessionId}`}
            savedCity={savedCity}
            selectedCity={selectedCity}
            onCityChange={handleSharedCityChange}
            searchQuery={searchQuery}
            onSearchQueryChange={handleSharedSearchChange}
            onClearFilters={handleClearSharedFilters}
            onClearSearch={handleClearSearchOnly}
            onFocusCity={focusCityControl}
            onFocusSearch={focusSearchControl}
            isSimulationOpen={isSimulationOpen}
            onExploreSimulation={hostedPortfolio ? null : handleExploreSimulationFromEmpty}
            hideSearchControls
          />
        )}
      </main>
    </div>
  )
}

export default HospitalsPage
