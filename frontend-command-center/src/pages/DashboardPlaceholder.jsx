import { useDispatch, useSelector } from 'react-redux'
import { useNavigate } from 'react-router-dom'
import { logout } from '../store/authSlice.js'

function formatRoleLabel(role) {
  if (!role) {
    return 'UNASSIGNED'
  }
  return role.replaceAll('_', ' ')
}

function DashboardPlaceholder() {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const user = useSelector((state) => state.auth.user)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const scopeLabel = user?.hospitalCode
    ? user.hospitalCode
    : isCityAuthority
      ? 'Citywide Authority'
      : 'Not assigned'

  function handleSignOut() {
    dispatch(logout())
    navigate('/login', { replace: true })
  }

  return (
    <div className="d-flex flex-column min-vh-100">
      <header className="bg-white border-bottom shadow-sm">
        <nav
          className="navbar container py-3"
          aria-label="CareGrid Staff Command Center navigation"
        >
          <div className="d-flex flex-wrap align-items-center justify-content-between w-100 gap-2">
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

            <div className="d-flex align-items-center gap-3">
              <div className="d-inline-flex align-items-center gap-2 px-3 py-1 rounded-pill bg-success-subtle text-success-emphasis border border-success-subtle small fw-semibold">
                <span className="status-dot bg-success" aria-hidden="true" />
                <span>Authenticated</span>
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

      <main className="container py-4 py-md-5 flex-grow-1">
        <div className="row justify-content-center">
          <div className="col-12 col-lg-8">
            <section
              className="card border-0 shadow-sm mb-4"
              aria-labelledby="session-heading"
            >
              <div className="card-body p-4">
                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
                  <div>
                    <h1 id="session-heading" className="h4 fw-bold text-dark mb-1">
                      Verified Staff Session
                    </h1>
                    <p className="text-secondary small mb-0">
                      Identity and access scope loaded directly from{' '}
                      <code>GET /api/core/auth/me</code>.
                    </p>
                  </div>
                  <span
                    className={`badge rounded-pill px-3 py-2 ${
                      isCityAuthority
                        ? 'bg-primary-subtle text-primary-emphasis border border-primary-subtle'
                        : 'bg-info-subtle text-info-emphasis border border-info-subtle'
                    }`}
                  >
                    {formatRoleLabel(user?.role)}
                  </span>
                </div>

                <dl className="row mb-0 g-3">
                  <div className="col-12 col-sm-4">
                    <dt className="text-secondary small fw-medium">Username</dt>
                    <dd className="fs-6 fw-semibold text-dark mb-0">
                      {user?.username}
                    </dd>
                  </div>

                  <div className="col-12 col-sm-4">
                    <dt className="text-secondary small fw-medium">Role</dt>
                    <dd className="fs-6 fw-semibold text-dark mb-0">
                      {user?.role || 'NONE'}
                    </dd>
                  </div>

                  <div className="col-12 col-sm-4">
                    <dt className="text-secondary small fw-medium">
                      Assigned Scope
                    </dt>
                    <dd className="fs-6 fw-semibold text-dark mb-0">
                      {scopeLabel}
                    </dd>
                  </div>
                </dl>
              </div>
            </section>

            <div className="alert alert-info border-0 shadow-sm mb-0" role="status">
              <strong className="d-block mb-1">
                Live Hospital Bed Grid — Coming in M3-Step 2
              </strong>
              <p className="small mb-0">
                Authentication and RBAC session verification are complete. The
                live Bed Grid with atomic Hold and Admit controls will be added
                in the next step. JWT tokens are kept strictly in Redux memory,
                so refreshing the page returns you to the sign-in screen.
              </p>
            </div>
          </div>
        </div>
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Staff Command Center</span>
          <span>Operations Network · Session tokens in memory only</span>
        </div>
      </footer>
    </div>
  )
}

export default DashboardPlaceholder
