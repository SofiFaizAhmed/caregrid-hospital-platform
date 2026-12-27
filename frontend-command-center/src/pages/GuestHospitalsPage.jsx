import { useCallback, useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import { useLocation, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HEADING_ID,
  buildOpdTrackerCloseTarget,
  buildOpdTrackerOpenTarget,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
} from '../utils/opdTrackerToggle.js'

function GuestHospitalsPage() {
  const { pathname, search, hash } = useLocation()
  const navigate = useNavigate()
  const sessionId = useSelector((state) => state.auth.sessionId)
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
        showGuestAuthLinks
        showTrackOpd
        onTrackOpdClick={handleOpenTracker}
      />

      <main className="container caregrid-public-container px-3 py-3 py-md-4 flex-grow-1">
        <div className="mb-2 mb-md-3">
          <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2">
            <h1 className="h4 fw-bold caregrid-navy mb-0 caregrid-page-title">
              Find a hospital
            </h1>
            <span className="small text-secondary caregrid-lead-copy">
              No account required
            </span>
          </div>
          <p className="text-warning-emphasis fw-semibold small mb-0 mt-1 caregrid-lead-copy" role="note">
            Fictional demo · Simulated bed counts and waits
          </p>
        </div>

        {isTrackerOpen && (
          <OpdTokenTracker key={sessionId} onClose={handleCloseTracker} />
        )}

        <CityHospitalBrowser focusCitySelector={focusCitySelector} />
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container caregrid-public-container px-3 d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Public Directory</span>
          <span>Fictional simulation data · Confirm directly with hospitals</span>
        </div>
      </footer>
    </div>
  )
}

export default GuestHospitalsPage
