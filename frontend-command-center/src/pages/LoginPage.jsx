import { useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Navigate, useNavigate } from 'react-router-dom'
import { clearAuthError, loginAndLoadProfile } from '../store/authSlice.js'

const LOCAL_DEV_ACCOUNTS = [
  { username: 'nurse_hosp001', label: 'nurse_hosp001' },
  { username: 'nurse_hosp002', label: 'nurse_hosp002' },
  { username: 'city_admin', label: 'city_admin' },
]

const LOCAL_DEV_DEFAULT_PASSWORD = 'CareGrid-Local-Dev-2026!'

function LoginPage() {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const { accessToken, user, status, error, errorType } = useSelector(
    (state) => state.auth
  )

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [validationError, setValidationError] = useState(null)

  if (accessToken && user) {
    return <Navigate to="/dashboard" replace />
  }

  const isLoading = status === 'loading'
  const alertMessage = validationError || error
  const alertTitle =
    errorType === 'locked'
      ? 'Workstation Locked'
      : errorType === 'expired'
        ? 'Session Expired'
        : errorType === 'network'
          ? 'Backend Unreachable'
          : errorType === 'credentials'
            ? 'Authentication Failed'
            : validationError
              ? 'Missing Credentials'
              : 'Sign-In Error'

  function handleFieldChange(setter) {
    return (event) => {
      setter(event.target.value)
      if (validationError) {
        setValidationError(null)
      }
      if (error) {
        dispatch(clearAuthError())
      }
    }
  }

  function handleQuickFill(accountUsername) {
    setUsername(accountUsername)
    setPassword(LOCAL_DEV_DEFAULT_PASSWORD)
    setValidationError(null)
    if (error) {
      dispatch(clearAuthError())
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()

    if (!username.trim() || !password) {
      setValidationError('Enter both your staff username and password.')
      return
    }

    const resultAction = await dispatch(
      loginAndLoadProfile({ username, password })
    )

    if (loginAndLoadProfile.fulfilled.match(resultAction)) {
      navigate('/dashboard', { replace: true })
    }
  }

  return (
    <div className="min-vh-100 d-flex flex-column justify-content-center align-items-center px-3 py-4">
      <div className="card border-0 shadow-sm login-card">
        <div className="card-body p-4 p-sm-5">
          <div className="d-flex align-items-center gap-3 mb-4">
            <svg
              width="40"
              height="40"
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
            <div>
              <h1 className="h4 fw-bold text-dark mb-0">CareGrid</h1>
              <p className="text-secondary small mb-0">
                Staff Command Center
              </p>
            </div>
          </div>

          <p className="text-secondary small mb-4">
            Sign in with your assigned staff account to manage hospital beds or
            monitor citywide capacity.
          </p>

          {alertMessage && (
            <div
              className={`alert ${
                errorType === 'network' ||
                errorType === 'expired' ||
                errorType === 'locked'
                  ? 'alert-warning'
                  : 'alert-danger'
              } py-2 px-3 small`}
              role="alert"
            >
              <strong className="d-block">{alertTitle}</strong>
              <span>{alertMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate>
            <div className="mb-3">
              <label htmlFor="staff-username" className="form-label fw-medium">
                Username
              </label>
              <input
                id="staff-username"
                name="username"
                type="text"
                className="form-control"
                autoComplete="username"
                value={username}
                onChange={handleFieldChange(setUsername)}
                disabled={isLoading}
                required
              />
            </div>

            <div className="mb-4">
              <label htmlFor="staff-password" className="form-label fw-medium">
                Password
              </label>
              <input
                id="staff-password"
                name="password"
                type="password"
                className="form-control"
                autoComplete="current-password"
                value={password}
                onChange={handleFieldChange(setPassword)}
                disabled={isLoading}
                required
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
              disabled={isLoading}
            >
              {isLoading && (
                <span
                  className="spinner-border spinner-border-sm"
                  aria-hidden="true"
                />
              )}
              <span>{isLoading ? 'Signing in...' : 'Sign In'}</span>
            </button>
          </form>

          {import.meta.env.DEV && (
            <div className="mt-4 pt-3 border-top">
              <p className="text-secondary small fw-semibold mb-2">
                Local Dev Quick-Fill
              </p>
              <div className="d-flex flex-wrap gap-2">
                {LOCAL_DEV_ACCOUNTS.map((account) => (
                  <button
                    key={account.username}
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    onClick={() => handleQuickFill(account.username)}
                    disabled={isLoading}
                  >
                    {account.label}
                  </button>
                ))}
              </div>
              <p className="text-secondary small mt-2 mb-0">
                Available only in local development builds. Populates the seeded
                staff username and local dev password.
              </p>
            </div>
          )}
        </div>
      </div>

      <p className="text-secondary small mt-3 mb-0 text-center">
        CareGrid Operations Network · Tokens held in memory only
      </p>
    </div>
  )
}

export default LoginPage
