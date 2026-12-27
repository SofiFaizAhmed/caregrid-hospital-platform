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

function UserHomePage() {
  const { pathname, search, hash } = useLocation()
  const navigate = useNavigate()
  const user = useSelector((state) => state.auth.user)
  const sessionId = useSelector((state) => state.auth.sessionId)
  const displayName = user?.username || 'Guest'
  const savedCity = user?.savedCity || ''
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
    }
  }, [isTrackerOpen, focusTrackerHeading])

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
      <CareGridHeader showTrackOpd onTrackOpdClick={handleOpenTracker} />

      <main className="container caregrid-public-container px-3 py-3 py-md-4 flex-grow-1">
        <div className="mb-2 mb-md-3">
          <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2">
            <h1
              id="public-home-heading"
              className="h4 fw-bold caregrid-navy mb-0 caregrid-page-title"
            >
              Find a hospital
            </h1>
            <p className="text-secondary small mb-0 text-break caregrid-lead-copy">
              Hi, <strong className="caregrid-navy">{displayName}</strong>
              {' · '}Saved city:{' '}
              <strong className="caregrid-navy">{savedCity || 'Not set'}</strong>
            </p>
          </div>
          <p className="text-warning-emphasis fw-semibold small mb-0 mt-1 caregrid-lead-copy" role="note">
            Fictional demo · Simulated bed counts and waits
          </p>
        </div>

        {isTrackerOpen && (
          <OpdTokenTracker key={sessionId} onClose={handleCloseTracker} />
        )}

        <CityHospitalBrowser
          initialCity={savedCity}
          focusCitySelector={focusCitySelector}
        />
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container caregrid-public-container px-3 d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Public Account</span>
          <span>Fictional simulation data · No medical records stored</span>
        </div>
      </footer>
    </div>
  )
}

export default UserHomePage
