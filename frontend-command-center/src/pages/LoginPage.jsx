import { useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CareNetworkIllustration from '../components/CareNetworkIllustration.jsx'
import PasswordField from '../components/PasswordField.jsx'
import { ApiError, signupPublicUser } from '../services/api.js'
import { clearAuthError, loginAndLoadProfile } from '../store/authSlice.js'
import {
  PORTAL_DEV_ACCOUNTS,
  PORTAL_IDS,
  buildLoginCredentialsPayload,
  getPortalMeta,
  resolveInitialPortalState,
} from '../utils/authPortal.js'
import { getDefaultRouteForRole } from '../utils/roleRouting.js'

const LOCAL_DEV_DEFAULT_PASSWORD = 'CareGrid-Local-Dev-2026!'

function LoginPage() {
  const dispatch = useDispatch()
  const store = useStore()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const attemptRef = useRef(0)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const { accessToken, user, status, error, errorType } = useSelector(
    (state) => state.auth
  )

  const { portal: activePortal, mode: activeMode } =
    resolveInitialPortalState(searchParams)

  // Sign-in form state (shared credentials only; UI tabs never send a role).
  const [loginUsername, setLoginUsername] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginValidationError, setLoginValidationError] = useState(null)

  // Public User signup state (used exclusively in User -> Create Account).
  const [signupUsername, setSignupUsername] = useState('')
  const [signupCity, setSignupCity] = useState('')
  const [signupPassword, setSignupPassword] = useState('')
  const [signupPasswordConfirm, setSignupPasswordConfirm] = useState('')
  const [signupError, setSignupError] = useState(null)
  const [signupErrorKind, setSignupErrorKind] = useState('error')
  const [isSigningUp, setIsSigningUp] = useState(false)

  if (accessToken && user) {
    const targetRoute = getDefaultRouteForRole(user.role)
    if (targetRoute !== '/login') {
      return <Navigate to={targetRoute} replace />
    }
  }

  const portalMeta = getPortalMeta(activePortal)
  const isLoading = status === 'loading'
  const devAccounts = PORTAL_DEV_ACCOUNTS[activePortal] || []

  const loginAlertMessage = loginValidationError || error
  const loginAlertTitle =
    errorType === 'locked'
      ? 'Workstation Locked'
      : errorType === 'expired'
        ? 'Session Expired'
        : errorType === 'network'
          ? 'Backend Unreachable'
          : errorType === 'credentials'
            ? 'Authentication Failed'
            : loginValidationError
              ? 'Missing Credentials'
              : 'Sign-In Error'

  function syncUrlParams(nextPortal, nextMode) {
    const next = new URLSearchParams()
    next.set('portal', nextPortal)
    if (nextMode !== 'signin') {
      next.set('mode', nextMode)
    }
    setSearchParams(next, { replace: true })
  }

  function handleSelectPortal(nextPortal) {
    setLoginValidationError(null)
    setSignupError(null)
    if (error) {
      dispatch(clearAuthError())
    }
    syncUrlParams(nextPortal, 'signin')
  }

  function handleSelectMode(nextMode) {
    setLoginValidationError(null)
    setSignupError(null)
    if (error) {
      dispatch(clearAuthError())
    }
    syncUrlParams(activePortal, nextMode)
  }

  function handleLoginFieldChange(setter) {
    return (event) => {
      setter(event.target.value)
      if (loginValidationError) {
        setLoginValidationError(null)
      }
      if (error) {
        dispatch(clearAuthError())
      }
    }
  }

  function handleQuickFill(accountUsername) {
    setLoginUsername(accountUsername)
    setLoginPassword(LOCAL_DEV_DEFAULT_PASSWORD)
    setLoginValidationError(null)
    if (error) {
      dispatch(clearAuthError())
    }
  }

  async function handleSignInSubmit(event) {
    event.preventDefault()

    if (!loginUsername.trim() || !loginPassword) {
      setLoginValidationError('Enter both your username and password.')
      return
    }

    const attemptId = ++attemptRef.current
    const credentials = buildLoginCredentialsPayload({
      username: loginUsername,
      password: loginPassword,
    })
    const resultAction = await dispatch(loginAndLoadProfile(credentials))

    if (!isMountedRef.current || attemptId !== attemptRef.current) {
      return
    }

    if (
      loginAndLoadProfile.fulfilled.match(resultAction) &&
      !resultAction.payload?.staleLogin
    ) {
      const currentAuth = store.getState().auth
      if (!currentAuth.accessToken || !currentAuth.user) {
        return
      }
      const targetRoute = getDefaultRouteForRole(currentAuth.user.role)
      navigate(targetRoute, { replace: true })
    }
  }

  async function handleSignupSubmit(event) {
    event.preventDefault()

    const trimmedUsername = signupUsername.trim()
    const trimmedCity = signupCity.trim()

    if (
      !trimmedUsername ||
      !trimmedCity ||
      !signupPassword ||
      !signupPasswordConfirm
    ) {
      setSignupErrorKind('validation')
      setSignupError('Complete all fields to create your public account.')
      return
    }

    if (signupPassword !== signupPasswordConfirm) {
      setSignupErrorKind('validation')
      setSignupError('Passwords do not match.')
      return
    }

    const attemptId = ++attemptRef.current
    setIsSigningUp(true)
    setSignupError(null)

    try {
      await signupPublicUser({
        username: trimmedUsername,
        password: signupPassword,
        passwordConfirm: signupPasswordConfirm,
        city: trimmedCity,
      })

      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }

      const loginResult = await dispatch(
        loginAndLoadProfile(
          buildLoginCredentialsPayload({
            username: trimmedUsername,
            password: signupPassword,
          })
        )
      )

      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }

      if (
        loginAndLoadProfile.fulfilled.match(loginResult) &&
        !loginResult.payload?.staleLogin
      ) {
        const currentAuth = store.getState().auth
        if (!currentAuth.accessToken || !currentAuth.user) {
          return
        }
        const targetRoute = getDefaultRouteForRole(currentAuth.user.role)
        navigate(targetRoute, { replace: true })
        return
      }

      if (loginResult.payload?.staleLogin) {
        return
      }

      setSignupErrorKind('warning')
      setSignupError(
        'Your account was created, but automatic sign-in failed. Please sign in manually.'
      )
      setLoginUsername(trimmedUsername)
      syncUrlParams('user', 'signin')
    } catch (signupErr) {
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      if (signupErr instanceof ApiError) {
        setSignupErrorKind(signupErr.type === 'rate_limit' ? 'warning' : 'error')
        setSignupError(signupErr.message)
      } else {
        setSignupErrorKind('error')
        setSignupError('Unable to create your account right now.')
      }
    } finally {
      if (isMountedRef.current && attemptId === attemptRef.current) {
        setIsSigningUp(false)
      }
    }
  }

  return (
    <div className="min-vh-100 d-flex flex-column">
      <CareGridHeader />

      <main className="flex-grow-1 d-flex flex-column justify-content-center align-items-center px-3 py-3 py-lg-5">
        <div className="card border-0 shadow-sm overflow-hidden caregrid-auth-shell">
          <div className="row g-0">
            {/* Left Healthcare Identity Column (appears below form on mobile) */}
            <div className="col-12 col-lg-5 order-2 order-lg-1 caregrid-hero-panel p-4 p-lg-5 d-flex flex-column justify-content-between gap-4">
              <div>
                <div className="bg-white rounded-3 d-inline-flex align-items-center px-3 py-2 shadow-sm mb-3">
                  <img
                    src="/brand/caregrid.svg"
                    alt="CareGrid"
                    height="30"
                  />
                </div>
                <h1 className="h3 fw-bold mb-2">
                  Real-Time Hospital Capacity &amp; OPD Access
                </h1>
                <p className="small mb-0 text-white-50">
                  Unified portal connecting public visitors, hospital clinical
                  teams, administrators, and city health authorities — with
                  server-verified role routing.
                </p>
              </div>

              <div className="my-1">
                <CareNetworkIllustration />
              </div>

              <div className="rounded-3 p-3 small" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
                <strong className="d-block text-white mb-1">
                  Fictional Demonstration Data
                </strong>
                <span className="text-white-50">
                  CareGrid displays fictional demonstration hospital data and is
                  not for real medical emergencies or clinical decisions.
                </span>
              </div>
            </div>

            {/* Right Interactive Portal Column (appears first on mobile) */}
            <div className="col-12 col-lg-7 order-1 order-lg-2 bg-white p-4 p-sm-5 d-flex flex-column justify-content-center">
              {/* Mobile-first compact logo & demo notice */}
              <div className="d-lg-none mb-3 pb-3 border-bottom d-flex flex-wrap align-items-center justify-content-between gap-2">
                <img src="/brand/caregrid.svg" alt="CareGrid" height="28" />
                <span className="badge rounded-pill bg-warning-subtle text-warning-emphasis border border-warning-subtle">
                  Fictional Demo Data
                </span>
              </div>

              {/* Three Portal Tabs */}
              <div
                className="row g-2 mb-4"
                role="tablist"
                aria-label="Choose CareGrid portal"
              >
                {PORTAL_IDS.map((portalId) => {
                  const meta = getPortalMeta(portalId)
                  const selected = activePortal === portalId
                  return (
                    <div key={portalId} className="col-4">
                      <button
                        type="button"
                        role="tab"
                        id={`portal-tab-${portalId}`}
                        aria-selected={selected}
                        aria-controls={`portal-panel-${portalId}`}
                        className={`btn w-100 py-2 px-2 fw-semibold small caregrid-portal-tab ${
                          selected ? 'active' : ''
                        }`}
                        onClick={() => handleSelectPortal(portalId)}
                      >
                        {meta.label}
                      </button>
                    </div>
                  )
                })}
              </div>

              <div
                id={`portal-panel-${activePortal}`}
                role="tabpanel"
                aria-labelledby={`portal-tab-${activePortal}`}
              >
                <div className="mb-3">
                  <span className={`badge rounded-pill mb-2 ${portalMeta.badgeClass}`}>
                    {portalMeta.badge}
                  </span>
                  <h2 className="h4 fw-bold text-dark mb-1">
                    {portalMeta.heading}
                  </h2>
                  <p className="text-secondary small mb-0">
                    {portalMeta.description}
                  </p>
                </div>

                {/* Secondary mode toggle (Sign In / Create Account or Invitation Info) */}
                <div
                  className="btn-group w-100 mb-3"
                  role="group"
                  aria-label={`${portalMeta.label} portal options`}
                >
                  <button
                    type="button"
                    className={`btn btn-sm fw-semibold ${
                      activeMode === 'signin'
                        ? 'btn-primary'
                        : 'btn-outline-primary'
                    }`}
                    aria-pressed={activeMode === 'signin'}
                    onClick={() => handleSelectMode('signin')}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm fw-semibold ${
                      activeMode === portalMeta.secondaryMode
                        ? 'btn-primary'
                        : 'btn-outline-primary'
                    }`}
                    aria-pressed={activeMode === portalMeta.secondaryMode}
                    onClick={() => handleSelectMode(portalMeta.secondaryMode)}
                  >
                    {portalMeta.secondaryToggleLabel}
                  </button>
                </div>

                {/* SIGN IN MODE (all 3 portals use the exact same backend login) */}
                {activeMode === 'signin' && (
                  <>
                    {loginAlertMessage && (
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
                        <strong className="d-block">{loginAlertTitle}</strong>
                        <span>{loginAlertMessage}</span>
                      </div>
                    )}

                    <form onSubmit={handleSignInSubmit} noValidate>
                      <div className="mb-3">
                        <label
                          htmlFor="login-username"
                          className="form-label fw-medium small text-dark mb-1"
                        >
                          Username
                        </label>
                        <input
                          id="login-username"
                          name="username"
                          type="text"
                          className="form-control"
                          autoComplete="username"
                          value={loginUsername}
                          onChange={handleLoginFieldChange(setLoginUsername)}
                          disabled={isLoading}
                          required
                        />
                      </div>

                      <PasswordField
                        id="login-password"
                        name="password"
                        label="Password"
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={handleLoginFieldChange(setLoginPassword)}
                        disabled={isLoading}
                        required
                      />

                      <button
                        type="submit"
                        className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2 mt-2"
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

                    <p className="text-secondary small mt-2 mb-0">
                      Access is verified strictly by the server — selecting a
                      portal tab never grants a role.
                    </p>
                  </>
                )}

                {/* USER -> CREATE ACCOUNT MODE */}
                {activePortal === 'user' && activeMode === 'signup' && (
                  <>
                    {signupError && (
                      <div
                        className={`alert ${
                          signupErrorKind === 'warning'
                            ? 'alert-warning'
                            : 'alert-danger'
                        } py-2 px-3 small`}
                        role="alert"
                      >
                        {signupError}
                      </div>
                    )}

                    <form onSubmit={handleSignupSubmit} noValidate>
                      <div className="mb-3">
                        <label
                          htmlFor="signup-username"
                          className="form-label fw-medium small text-dark mb-1"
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
                          value={signupUsername}
                          onChange={(event) => {
                            setSignupUsername(event.target.value)
                            if (signupError) {
                              setSignupError(null)
                            }
                          }}
                          disabled={isSigningUp}
                          required
                        />
                      </div>

                      <div className="mb-3">
                        <label
                          htmlFor="signup-city"
                          className="form-label fw-medium small text-dark mb-1"
                        >
                          Saved City
                        </label>
                        <input
                          id="signup-city"
                          name="city"
                          type="text"
                          className="form-control"
                          placeholder="e.g., New Delhi"
                          maxLength={120}
                          value={signupCity}
                          onChange={(event) => {
                            setSignupCity(event.target.value)
                            if (signupError) {
                              setSignupError(null)
                            }
                          }}
                          disabled={isSigningUp}
                          required
                        />
                      </div>

                      <PasswordField
                        id="signup-password"
                        name="password"
                        label="Password"
                        autoComplete="new-password"
                        value={signupPassword}
                        onChange={(event) => {
                          setSignupPassword(event.target.value)
                          if (signupError) {
                            setSignupError(null)
                          }
                        }}
                        disabled={isSigningUp}
                        required
                      />

                      <PasswordField
                        id="signup-password-confirm"
                        name="passwordConfirm"
                        label="Confirm Password"
                        autoComplete="new-password"
                        value={signupPasswordConfirm}
                        onChange={(event) => {
                          setSignupPasswordConfirm(event.target.value)
                          if (signupError) {
                            setSignupError(null)
                          }
                        }}
                        disabled={isSigningUp}
                        required
                      />

                      <button
                        type="submit"
                        className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2 mt-2"
                        disabled={isSigningUp}
                      >
                        {isSigningUp && (
                          <span
                            className="spinner-border spinner-border-sm"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {isSigningUp
                            ? 'Creating account...'
                            : 'Create Public Account'}
                        </span>
                      </button>
                    </form>

                    <p className="text-secondary small mt-2 mb-0">
                      Public accounts never grant access to hospital staff or
                      administrator tools. No email or medical records required.
                    </p>
                  </>
                )}

                {/* STAFF / ADMIN -> HONEST INVITATION-REQUIRED NOTICE */}
                {(activePortal === 'staff' || activePortal === 'admin') &&
                  activeMode === 'invite' && (
                    <div
                      className="alert alert-info border-info-subtle mb-0"
                      role="status"
                    >
                      <h3 className="h6 fw-bold text-info-emphasis mb-2">
                        {portalMeta.inviteTitle}
                      </h3>
                      <p className="small text-dark mb-2">
                        {portalMeta.inviteMessage}
                      </p>
                      <p className="small text-secondary mb-3">
                        {portalMeta.inviteActionNote}
                      </p>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary fw-semibold"
                        onClick={() => handleSelectMode('signin')}
                      >
                        Back to Sign In
                      </button>
                    </div>
                  )}

                {/* Direct No-Login Guest Actions (User portal) */}
                {activePortal === 'user' && (
                  <div className="mt-4 pt-3 border-top">
                    <p className="small fw-semibold text-dark mb-2">
                      Continue without signing in
                    </p>
                    <div className="d-flex flex-wrap gap-2">
                      <Link
                        to="/hospitals"
                        className="btn btn-sm btn-outline-primary fw-semibold"
                      >
                        Browse Hospitals
                      </Link>
                      <Link
                        to="/hospitals#opd-tracker-heading"
                        className="btn btn-sm btn-outline-secondary fw-semibold"
                      >
                        Track OPD Token
                      </Link>
                    </div>
                  </div>
                )}

                {/* Local Dev Quick-Fill (DEV builds only) */}
                {import.meta.env.DEV &&
                  activeMode === 'signin' &&
                  devAccounts.length > 0 && (
                    <div className="mt-4 pt-3 border-top">
                      <p className="text-secondary small fw-semibold mb-2">
                        Local Dev Quick-Fill ({portalMeta.label})
                      </p>
                      <div className="d-flex flex-wrap gap-2">
                        {devAccounts.map((account) => (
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
                        Available only in local development builds. Populates
                        fictional demo credentials.
                      </p>
                    </div>
                  )}
              </div>
            </div>
          </div>
        </div>

        <p className="text-secondary small mt-3 mb-0 text-center">
          CareGrid Operations Network · Tokens held in memory only · Fictional
          demonstration data
        </p>
      </main>
    </div>
  )
}

export default LoginPage
