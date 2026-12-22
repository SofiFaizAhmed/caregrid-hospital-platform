import { useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Link, useNavigate } from 'react-router-dom'
import { logout } from '../store/authSlice.js'
import { getDefaultRouteForRole, PUBLIC_ROLE } from '../utils/roleRouting.js'
import AmbulanceDemoModal from './AmbulanceDemoModal.jsx'

function formatRoleLabel(role) {
  if (!role) {
    return 'UNASSIGNED'
  }
  if (role === PUBLIC_ROLE) {
    return 'Public Account'
  }
  return role.replaceAll('_', ' ')
}

function CareGridHeader({ showGuestAuthLinks = false }) {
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
    ? user?.savedCity
      ? `City: ${user.savedCity}`
      : 'No saved city'
    : user?.hospitalCode
      ? user.hospitalCode
      : isCityAuthority
        ? 'Citywide Authority'
        : 'Unassigned'

  function handleSignOut() {
    dispatch(logout())
    navigate('/login', { replace: true })
  }

  return (
    <>
      <header className="bg-white border-bottom shadow-sm">
        <nav
          className="navbar container py-3"
          aria-label="CareGrid navigation"
        >
          <div className="d-flex flex-wrap align-items-center justify-content-between w-100 gap-2">
            <Link
              to={homeTarget}
              className="navbar-brand d-flex align-items-center gap-2 m-0 text-decoration-none"
            >
              <img
                src="/brand/caregrid.svg"
                alt="CareGrid"
                height="34"
                className="d-none d-sm-inline-block"
              />
              <img
                src="/brand/caregrid-icon.svg"
                alt="CareGrid"
                width="32"
                height="32"
                className="d-inline-block d-sm-none"
              />
            </Link>

            <div className="d-flex flex-wrap align-items-center gap-2">
              <button
                type="button"
                className="btn btn-sm btn-outline-danger fw-semibold"
                onClick={() => setShowAmbulanceModal(true)}
              >
                Call ambulance · Demo
              </button>

              {!isAuthenticated && showGuestAuthLinks && (
                <>
                  <Link
                    to="/login"
                    className="btn btn-sm btn-outline-primary fw-semibold"
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/signup"
                    className="btn btn-sm btn-primary fw-semibold"
                  >
                    Create account
                  </Link>
                </>
              )}

              {isAuthenticated && (
                <>
                  <div className="d-flex flex-wrap align-items-center gap-2 px-3 py-1 rounded-pill bg-light border small">
                    <span className="fw-semibold text-dark">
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
                    <span className="text-secondary">{scopeLabel}</span>
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary fw-semibold"
                    onClick={handleSignOut}
                  >
                    Sign Out
                  </button>
                </>
              )}
            </div>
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
