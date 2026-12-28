import { useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Link, useNavigate } from 'react-router-dom'
import { logout } from '../store/authSlice.js'
import { formatRoleLabel } from '../utils/healthcareLabels.js'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HASH,
} from '../utils/opdTrackerToggle.js'
import { getDefaultRouteForRole, PUBLIC_ROLE } from '../utils/roleRouting.js'
import AmbulanceDemoModal from './AmbulanceDemoModal.jsx'

function CareGridHeader({
  showGuestAuthLinks = false,
  showTrackOpd = false,
  showAmbulance = false,
  onTrackOpdClick = null,
}) {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const { accessToken, user } = useSelector((state) => state.auth)
  const [showAmbulanceModal, setShowAmbulanceModal] = useState(false)

  const isAuthenticated = Boolean(accessToken && user)
  const isPublicUser = user?.role === PUBLIC_ROLE
  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const homeTarget = isAuthenticated
    ? getDefaultRouteForRole(user?.role)
    : '/login'

  const scopeLabel = isPublicUser
    ? ''
    : user?.hospitalCode
      ? user.hospitalCode
      : isCityAuthority
        ? 'Citywide'
        : 'Unassigned'

  function handleSignOut() {
    dispatch(logout())
    navigate('/login', { replace: true })
  }

  return (
    <>
      <header className="bg-white border-bottom shadow-sm">
        <nav
          className="navbar container caregrid-public-container px-3 py-2"
          aria-label="CareGrid navigation"
        >
          <div className="d-flex flex-wrap align-items-center justify-content-between w-100 gap-2">
            <Link
              to={homeTarget}
              className="navbar-brand d-inline-flex align-items-center m-0 p-0 text-decoration-none order-1"
            >
              <img
                src="/brand/caregrid.svg"
                alt="CareGrid"
                className="caregrid-header-logo"
              />
            </Link>

            <div className="d-flex flex-wrap align-items-center justify-content-between justify-content-sm-end gap-2 order-3 order-sm-2 caregrid-header-secondary">
              {showTrackOpd &&
                (typeof onTrackOpdClick === 'function' ? (
                  <button
                    id={HEADER_TRACK_OPD_BUTTON_ID}
                    type="button"
                    className="btn btn-sm fw-semibold text-nowrap px-2 caregrid-nav-quiet caregrid-header-btn"
                    onClick={onTrackOpdClick}
                  >
                    Track OPD
                  </button>
                ) : (
                  <Link
                    id={HEADER_TRACK_OPD_BUTTON_ID}
                    to={`/hospitals${OPD_TRACKER_HASH}`}
                    className="btn btn-sm fw-semibold text-nowrap px-2 caregrid-nav-quiet caregrid-header-btn"
                  >
                    Track OPD
                  </Link>
                ))}

              {showAmbulance && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-danger fw-semibold text-nowrap px-2 px-sm-3 caregrid-header-btn"
                  onClick={() => setShowAmbulanceModal(true)}
                >
                  Ambulance (Demo)
                </button>
              )}

              {isAuthenticated && (
                <div className="d-flex flex-wrap align-items-center gap-2 px-2 py-1 rounded bg-light border small">
                  <span className="fw-semibold text-break caregrid-navy">
                    {user?.username}
                  </span>
                  <span
                    className={`badge rounded-pill ${
                      isPublicUser
                        ? 'bg-success-subtle text-success-emphasis border border-success-subtle'
                        : isCityAuthority
                          ? 'bg-primary-subtle text-primary-emphasis border border-primary-subtle'
                          : 'bg-info-subtle text-info-emphasis border border-info-subtle'
                    }`}
                  >
                    {formatRoleLabel(user?.role)}
                  </span>
                  {scopeLabel && (
                    <span className="text-secondary d-none d-sm-inline">
                      {scopeLabel}
                    </span>
                  )}
                </div>
              )}
            </div>

            {!isAuthenticated && showGuestAuthLinks && (
              <Link
                to="/login"
                className="btn btn-sm btn-primary fw-semibold text-nowrap px-3 order-2 order-sm-3 caregrid-header-btn"
              >
                Sign in
              </Link>
            )}

            {isAuthenticated && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary fw-semibold text-nowrap px-2 px-sm-3 order-2 order-sm-3 caregrid-header-btn"
                onClick={handleSignOut}
              >
                Sign Out
              </button>
            )}
          </div>
        </nav>
      </header>

      {showAmbulanceModal && (
        <AmbulanceDemoModal onClose={() => setShowAmbulanceModal(false)} />
      )}
    </>
  )
}

export default CareGridHeader
