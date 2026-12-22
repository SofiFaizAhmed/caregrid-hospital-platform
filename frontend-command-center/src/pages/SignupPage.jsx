import { useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import { ApiError, signupPublicUser } from '../services/api.js'
import { loginAndLoadProfile } from '../store/authSlice.js'
import { getDefaultRouteForRole } from '../utils/roleRouting.js'

function SignupPage() {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const { accessToken, user } = useSelector((state) => state.auth)

  const [username, setUsername] = useState('')
  const [city, setCity] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [errorMessage, setErrorMessage] = useState(null)
  const [errorKind, setErrorKind] = useState('error')
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (accessToken && user) {
    const targetRoute = getDefaultRouteForRole(user.role)
    if (targetRoute !== '/login') {
      return <Navigate to={targetRoute} replace />
    }
  }

  function clearError() {
    if (errorMessage) {
      setErrorMessage(null)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()

    const trimmedUsername = username.trim()
    const trimmedCity = city.trim()

    if (!trimmedUsername || !trimmedCity || !password || !passwordConfirm) {
      setErrorKind('validation')
      setErrorMessage('Complete all fields to create your public account.')
      return
    }

    if (password !== passwordConfirm) {
      setErrorKind('validation')
      setErrorMessage('Passwords do not match.')
      return
    }

    setIsSubmitting(true)
    setErrorMessage(null)

    try {
      await signupPublicUser({
        username: trimmedUsername,
        password,
        passwordConfirm,
        city: trimmedCity,
      })

      const loginResult = await dispatch(
        loginAndLoadProfile({ username: trimmedUsername, password })
      )

      if (loginAndLoadProfile.fulfilled.match(loginResult)) {
        const targetRoute = getDefaultRouteForRole(
          loginResult.payload?.user?.role
        )
        navigate(targetRoute, { replace: true })
        return
      }

      setErrorKind('warning')
      setErrorMessage(
        'Your account was created, but automatic sign-in failed. Please sign in manually.'
      )
      navigate('/login', { replace: true })
    } catch (error) {
      if (error instanceof ApiError) {
        setErrorKind(error.type === 'rate_limit' ? 'warning' : 'error')
        setErrorMessage(error.message)
      } else {
        setErrorKind('error')
        setErrorMessage('Unable to create your account right now.')
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="min-vh-100 d-flex flex-column">
      <CareGridHeader />

      <main className="flex-grow-1 d-flex flex-column justify-content-center align-items-center px-3 py-4">
        <div className="card border-0 shadow-sm login-card">
          <div className="card-body p-4 p-sm-5">
            <div className="mb-3">
              <img
                src="/brand/caregrid.svg"
                alt="CareGrid"
                height="36"
                className="mb-2"
              />
              <h1 className="h4 fw-bold text-dark mb-1">
                Create Public Account
              </h1>
              <p className="text-secondary small mb-0">
                Save your preferred city for quick access. No email, medical
                records, or home address required.
              </p>
            </div>

            {errorMessage && (
              <div
                className={`alert ${
                  errorKind === 'warning' ? 'alert-warning' : 'alert-danger'
                } py-2 px-3 small`}
                role="alert"
              >
                {errorMessage}
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate>
              <div className="mb-3">
                <label
                  htmlFor="signup-username"
                  className="form-label fw-medium"
                >
                  Username
                </label>
                <input
                  id="signup-username"
                  name="username"
                  type="text"
                  className="form-control"
                  autoComplete="username"
                  maxLength={150}
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value)
                    clearError()
                  }}
                  disabled={isSubmitting}
                  required
                />
              </div>

              <div className="mb-3">
                <label htmlFor="signup-city" className="form-label fw-medium">
                  Saved City
                </label>
                <input
                  id="signup-city"
                  name="city"
                  type="text"
                  className="form-control"
                  placeholder="e.g., New Delhi"
                  maxLength={120}
                  value={city}
                  onChange={(event) => {
                    setCity(event.target.value)
                    clearError()
                  }}
                  disabled={isSubmitting}
                  required
                />
              </div>

              <div className="mb-3">
                <label
                  htmlFor="signup-password"
                  className="form-label fw-medium"
                >
                  Password
                </label>
                <input
                  id="signup-password"
                  name="password"
                  type="password"
                  className="form-control"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value)
                    clearError()
                  }}
                  disabled={isSubmitting}
                  required
                />
              </div>

              <div className="mb-4">
                <label
                  htmlFor="signup-password-confirm"
                  className="form-label fw-medium"
                >
                  Confirm Password
                </label>
                <input
                  id="signup-password-confirm"
                  name="passwordConfirm"
                  type="password"
                  className="form-control"
                  autoComplete="new-password"
                  value={passwordConfirm}
                  onChange={(event) => {
                    setPasswordConfirm(event.target.value)
                    clearError()
                  }}
                  disabled={isSubmitting}
                  required
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
                disabled={isSubmitting}
              >
                {isSubmitting && (
                  <span
                    className="spinner-border spinner-border-sm"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {isSubmitting ? 'Creating account...' : 'Create Account'}
                </span>
              </button>
            </form>

            <div className="mt-3 text-center">
              <p className="text-secondary small mb-0">
                Already have an account?{' '}
                <Link to="/login" className="fw-semibold text-decoration-none">
                  Sign in
                </Link>
              </p>
            </div>
          </div>
        </div>

        <p className="text-secondary small mt-3 mb-0 text-center">
          Public accounts never have access to hospital staff tools.
        </p>
      </main>
    </div>
  )
}

export default SignupPage
