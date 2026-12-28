import { useCallback, useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import { useLocation, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import HospitalDirectory from '../components/HospitalDirectory.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HEADING_ID,
  buildOpdTrackerCloseTarget,
  buildOpdTrackerOpenTarget,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
} from '../utils/opdTrackerToggle.js'

function HospitalsPage({ signedIn = false }) {
  const { pathname, search, hash } = useLocation()
  const navigate = useNavigate()
  const { sessionId, user } = useSelector((state) => state.auth)
  const savedCity = signedIn ? user?.savedCity || '' : ''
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

  function handleOpenTracker() {
    if (shouldPushOpdTrackerHistory(hash)) {
      navigate(buildOpdTrackerOpenTarget({ pathname, search }))
    } else {
      focusTrackerHeading()
    }
  }

  function handleCloseTracker() {
    returnFocusRef.current = true
    navigate(buildOpdTrackerCloseTarget({ pathname, search }), {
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
          <button type="button" className="btn" aria-pressed={!simulation}
            onClick={() => navigate(pathname)}>Directory</button>
          <button type="button" className="btn" aria-pressed={simulation}
            onClick={() => navigate({ pathname, search: '?view=simulation' })}>Simulation</button>
        </div>

        {isTrackerOpen && (
          <OpdTokenTracker key={sessionId} onClose={handleCloseTracker} />
        )}

        {simulation ? (
          <>
            <p className="text-warning-emphasis fw-semibold mb-3" role="note">
              Fictional hospitals, simulated beds and waits. Do not use for medical decisions.
            </p>
            <CityHospitalBrowser key={sessionId} initialCity={savedCity} focusCitySelector={focusCitySelector} />
          </>
        ) : (
          <HospitalDirectory key={sessionId} savedCity={savedCity} />
        )}
      </main>
    </div>
  )
}

export default HospitalsPage
