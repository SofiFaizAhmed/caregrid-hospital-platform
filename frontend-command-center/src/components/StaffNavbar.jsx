import { useDispatch, useSelector } from 'react-redux'
import { useNavigate } from 'react-router-dom'
import { logout } from '../store/authSlice.js'

function formatRoleLabel(role) {
  if (!role) {
    return 'UNASSIGNED'
  }
  return role.replaceAll('_', ' ')
}

function StaffNavbar() {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const user = useSelector((state) => state.auth.user)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const scopeLabel = user?.hospitalCode
    ? user.hospitalCode
    : isCityAuthority
      ? 'Citywide Authority'
      : 'Unassigned'

  function handleSignOut() {
    dispatch(logout())
    navigate('/login', { replace: true })
  }

  return (
    <header className="bg-white border-bottom shadow-sm">
      <nav
        className="navbar container py-3"
        aria-label="CareGrid Staff Command Center navigation"
      >
        <div className="d-flex flex-wrap align-items-center justify-content-between w-100 gap-3">
          <div className="d-flex align-items-center gap-2">
            <svg
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect width="32" height="32" rx="8" fill="#0d6efd" />
              <path
                d="M14 8H18V14H24V18H18V24H14V18H8V14H14V8Z"
                fill="#ffffff"
              />
            </svg>
            <div className="lh-sm">
              <span className="fw-bold text-dark fs-5 d-block">CareGrid</span>
              <span className="text-secondary small">
                Staff Command Center
              </span>
            </div>
          </div>

          <div className="d-flex flex-wrap align-items-center gap-2">
            <div className="d-flex flex-wrap align-items-center gap-2 px-3 py-1 rounded-pill bg-light border small">
              <span className="fw-semibold text-dark">{user?.username}</span>
              <span
                className={`badge rounded-pill ${
                  isCityAuthority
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
              className="btn btn-sm btn-outline-danger fw-semibold"
              onClick={handleSignOut}
            >
              Sign Out
            </button>
          </div>
        </div>
      </nav>
    </header>
  )
}

export default StaffNavbar
