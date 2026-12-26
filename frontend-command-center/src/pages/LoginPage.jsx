import { useCallback, useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CareNetworkIllustration from '../components/CareNetworkIllustration.jsx'
import PasswordField from '../components/PasswordField.jsx'
import {
  ApiError,
  redeemStaffInvitation,
  requestInvitationEmailVerification,
  signupPublicUser,
} from '../services/api.js'
import {
  cancelPendingLogin,
  clearAuthError,
  loginAndLoadProfile,
} from '../store/authSlice.js'
import {
  GUEST_LINKS,
  PORTAL_IDS,
  buildLoginCredentialsPayload,
  createInitialPortalFormState,
  getNextPortalTabId,
  getPortalMeta,
  resetFormForContextChange,
  resolveInitialPortalState,
} from '../utils/authPortal.js'
import { getDefaultRouteForRole } from '../utils/roleRouting.js'

function LoginPage() {
  const dispatch = useDispatch()
  const store = useStore()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const attemptRef = useRef(0)
  const isMountedRef = useRef(true)
  const tabRefs = useRef({})
  const loginThunkRef = useRef(null)

  const cancelActiveLogin = useCallback(() => {
    attemptRef.current += 1
    const inFlightThunk = loginThunkRef.current
    loginThunkRef.current = null
    dispatch(cancelPendingLogin())
    if (inFlightThunk && typeof inFlightThunk.abort === 'function') {
      inFlightThunk.abort()
    }
  }, [dispatch])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      // Only cancel on unmount when a login request is actually in flight,
      // so initial dev double-mount never clears locked/expired alerts.
      if (loginThunkRef.current) {
        cancelActiveLogin()
      }
    }
  }, [cancelActiveLogin])

  const { accessToken, user, status, error, errorType } = useSelector(
    (state) => state.auth
  )

  const { portal: activePortal, mode: activeMode } =
    resolveInitialPortalState(searchParams)
  const activeContextKey = `${activePortal}:${activeMode}`

  const [rawFormState, setFormState] = useState(() =>
    createInitialPortalFormState({ portal: activePortal, mode: activeMode })
  )
  const [isSigningUp, setIsSigningUp] = useState(false)
  const [signupCityCandidates, setSignupCityCandidates] = useState([])
  const [isSubmittingInvite, setIsSubmittingInvite] = useState(false)

  // Guarantee clean reset on URL-driven switches (tabs, mode toggles, Back/Forward).
  const formState =
    rawFormState.contextKey === activeContextKey
      ? rawFormState
      : resetFormForContextChange(rawFormState, {
          nextPortal: activePortal,
          nextMode: activeMode,
        })

  const prevContextRef = useRef(activeContextKey)
  useEffect(() => {
    if (prevContextRef.current !== activeContextKey) {
      prevContextRef.current = activeContextKey
      cancelActiveLogin()
    }
  }, [activeContextKey, cancelActiveLogin])

  if (accessToken && user) {
    const targetRoute = getDefaultRouteForRole(user.role)
    if (targetRoute !== '/login') {
      return <Navigate to={targetRoute} replace />
    }
  }

  const portalMeta = getPortalMeta(activePortal)
  const isLoading = status === 'loading'
  const {
    resetSeq,
    loginUsername,
    loginPassword,
    loginValidationError,
    loginNotice,
    signupUsername,
    signupCity,
    signupPassword,
    signupPasswordConfirm,
    signupError,
    signupErrorKind,
    inviteStep,
    inviteCode,
    inviteEmail,
    inviteVerificationCode,
    inviteUsername,
    invitePassword,
    invitePasswordConfirm,
    inviteError,
    inviteErrorKind,
    inviteNotice,
  } = formState

  const loginAlertMessage = loginValidationError || error || loginNotice
  const isInfoNotice = !loginValidationError && !error && Boolean(loginNotice)
  const loginAlertTitle =
    errorType === 'locked'
      ? 'Workstation Locked'
      : errorType === 'expired'
        ? 'Session Expired'
        : errorType === 'network'
          ? 'Service Temporarily Unavailable'
          : errorType === 'credentials'
            ? 'Sign-In Failed'
            : loginValidationError
              ? 'Missing Details'
              : isInfoNotice
                ? 'Account Created'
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
    if (nextPortal === activePortal) {
      return
    }
    cancelActiveLogin()
    setIsSigningUp(false)
    setSignupCityCandidates([])
    setIsSubmittingInvite(false)
    setFormState((prev) =>
      resetFormForContextChange(prev, {
        nextPortal,
        nextMode: 'signin',
      })
    )
    syncUrlParams(nextPortal, 'signin')
  }

  function handlePortalTabKeyDown(event, portalId) {
    const nextPortal = getNextPortalTabId(portalId, event.key)
    if (!nextPortal) {
      return
    }
    event.preventDefault()
    handleSelectPortal(nextPortal)
    tabRefs.current[nextPortal]?.focus()
  }

  function handleSelectMode(nextMode) {
    if (nextMode === activeMode) {
      return
    }
    cancelActiveLogin()
    setIsSigningUp(false)
    setSignupCityCandidates([])
    setIsSubmittingInvite(false)
    setFormState((prev) =>
      resetFormForContextChange(prev, {
        nextPortal: activePortal,
        nextMode,
      })
    )
    syncUrlParams(activePortal, nextMode)
  }

  function syncFormContext(prev) {
    return prev.contextKey === activeContextKey
      ? prev
      : resetFormForContextChange(prev, {
          nextPortal: activePortal,
          nextMode: activeMode,
        })
  }

  function updateFormField(
    fieldName,
    {
      clearLoginErrors = false,
      clearSignupErrors = false,
      clearInviteErrors = false,
    } = {}
  ) {
    return (event) => {
      const value = event.target.value
      setFormState((prev) => ({
        ...syncFormContext(prev),
        [fieldName]: value,
        ...(clearLoginErrors
          ? { loginValidationError: null, loginNotice: null }
          : {}),
        ...(clearSignupErrors ? { signupError: null } : {}),
        ...(clearInviteErrors ? { inviteError: null } : {}),
      }))
      if (clearLoginErrors && error) {
        dispatch(clearAuthError())
      }
    }
  }

  async function handleSignInSubmit(event) {
    event.preventDefault()

    if (!loginUsername.trim() || !loginPassword) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        loginValidationError: 'Enter both your username and password.',
        loginNotice: null,
      }))
      return
    }

    const attemptId = ++attemptRef.current
    const credentials = buildLoginCredentialsPayload({
      username: loginUsername,
      password: loginPassword,
    })
    const thunkPromise = dispatch(loginAndLoadProfile(credentials))
    loginThunkRef.current = thunkPromise
    const resultAction = await thunkPromise
    if (loginThunkRef.current === thunkPromise) {
      loginThunkRef.current = null
    }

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
      setFormState((prev) => ({
        ...syncFormContext(prev),
        signupErrorKind: 'validation',
        signupError: 'Complete all fields to create your public account.',
      }))
      return
    }

    if (signupPassword !== signupPasswordConfirm) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        signupErrorKind: 'validation',
        signupError: 'Passwords do not match.',
      }))
      return
    }

    const attemptId = ++attemptRef.current
    setIsSigningUp(true)
    setSignupCityCandidates([])
    setFormState((prev) => ({ ...syncFormContext(prev), signupError: null }))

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

      const thunkPromise = dispatch(
        loginAndLoadProfile(
          buildLoginCredentialsPayload({
            username: trimmedUsername,
            password: signupPassword,
          })
        )
      )
      loginThunkRef.current = thunkPromise
      const loginResult = await thunkPromise
      if (loginThunkRef.current === thunkPromise) {
        loginThunkRef.current = null
      }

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

      setFormState((prev) => ({
        ...createInitialPortalFormState({ portal: 'user', mode: 'signin' }),
        resetSeq: prev.resetSeq + 1,
        loginUsername: trimmedUsername,
        loginNotice:
          'Your account is ready. Please sign in with your new username and password.',
      }))
      prevContextRef.current = 'user:signin'
      syncUrlParams('user', 'signin')
    } catch (signupErr) {
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      if (signupErr instanceof ApiError) {
        if (
          signupErr.code === 'CITY_AMBIGUOUS' &&
          Array.isArray(signupErr.candidates) &&
          signupErr.candidates.length > 0
        ) {
          setSignupCityCandidates(signupErr.candidates)
          setFormState((prev) => ({
            ...syncFormContext(prev),
            signupErrorKind: 'warning',
            signupError: signupErr.message,
          }))
          return
        }
        setSignupCityCandidates([])
        setFormState((prev) => ({
          ...syncFormContext(prev),
          signupErrorKind:
            signupErr.type === 'rate_limit' ? 'warning' : 'error',
          signupError: signupErr.message,
        }))
      } else {
        setSignupCityCandidates([])
        setFormState((prev) => ({
          ...syncFormContext(prev),
          signupErrorKind: 'error',
          signupError: 'Unable to create your account right now.',
        }))
      }
    } finally {
      if (isMountedRef.current && attemptId === attemptRef.current) {
        setIsSigningUp(false)
      }
    }
  }

  async function handleRequestInviteCode(event) {
    event.preventDefault()
    const trimmedCode = inviteCode.trim()
    const trimmedEmail = inviteEmail.trim().toLowerCase()
    if (!trimmedCode || !trimmedEmail) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteErrorKind: 'validation',
        inviteError: 'Enter both your invitation code and invited email address.',
        inviteNotice: null,
      }))
      return
    }

    const attemptId = ++attemptRef.current
    setIsSubmittingInvite(true)
    setFormState((prev) => ({
      ...syncFormContext(prev),
      inviteError: null,
      inviteNotice: null,
    }))

    try {
      await requestInvitationEmailVerification({
        invitationCode: trimmedCode,
        email: trimmedEmail,
      })
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteStep: 2,
        resetSeq: prev.resetSeq + 1,
        inviteCode: trimmedCode,
        inviteEmail: trimmedEmail,
        inviteVerificationCode: '',
        invitePassword: '',
        invitePasswordConfirm: '',
        inviteError: null,
        inviteNotice:
          'Verification code sent to your invited email. It expires in 10 minutes.',
      }))
    } catch (inviteErr) {
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteErrorKind:
          inviteErr instanceof ApiError && inviteErr.type === 'rate_limit'
            ? 'warning'
            : 'error',
        inviteError:
          inviteErr instanceof ApiError
            ? inviteErr.message
            : 'Unable to send the verification code right now.',
      }))
    } finally {
      if (isMountedRef.current && attemptId === attemptRef.current) {
        setIsSubmittingInvite(false)
      }
    }
  }

  function handleBackToInviteStep1() {
    attemptRef.current += 1
    setIsSubmittingInvite(false)
    setFormState((prev) => ({
      ...syncFormContext(prev),
      inviteStep: 1,
      resetSeq: prev.resetSeq + 1,
      inviteVerificationCode: '',
      invitePassword: '',
      invitePasswordConfirm: '',
      inviteError: null,
      inviteNotice: null,
    }))
  }

  async function handleRedeemInviteSubmit(event) {
    event.preventDefault()
    const trimmedCode = inviteCode.trim()
    const trimmedEmail = inviteEmail.trim().toLowerCase()
    const trimmedVcode = inviteVerificationCode.trim()
    const trimmedUsername = inviteUsername.trim()

    if (
      !trimmedCode ||
      !trimmedEmail ||
      !trimmedVcode ||
      !trimmedUsername ||
      !invitePassword ||
      !invitePasswordConfirm
    ) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteErrorKind: 'validation',
        inviteError: 'Complete all fields to finish setting up your account.',
      }))
      return
    }

    if (invitePassword !== invitePasswordConfirm) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteErrorKind: 'validation',
        inviteError: 'Passwords do not match.',
      }))
      return
    }

    const attemptId = ++attemptRef.current
    setIsSubmittingInvite(true)
    setFormState((prev) => ({
      ...syncFormContext(prev),
      inviteError: null,
    }))

    try {
      await redeemStaffInvitation({
        invitationCode: trimmedCode,
        email: trimmedEmail,
        verificationCode: trimmedVcode,
        username: trimmedUsername,
        password: invitePassword,
      })
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      setFormState((prev) => ({
        ...createInitialPortalFormState({
          portal: activePortal,
          mode: 'signin',
        }),
        resetSeq: prev.resetSeq + 1,
        loginNotice:
          'Account Created — sign in with your new username and password.',
      }))
      prevContextRef.current = `${activePortal}:signin`
      syncUrlParams(activePortal, 'signin')
    } catch (redeemErr) {
      if (!isMountedRef.current || attemptId !== attemptRef.current) {
        return
      }
      setFormState((prev) => ({
        ...syncFormContext(prev),
        inviteErrorKind:
          redeemErr instanceof ApiError && redeemErr.type === 'rate_limit'
            ? 'warning'
            : 'error',
        inviteError:
          redeemErr instanceof ApiError
            ? redeemErr.message
            : 'Unable to complete registration right now.',
      }))
    } finally {
      if (isMountedRef.current && attemptId === attemptRef.current) {
        setIsSubmittingInvite(false)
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
                  A unified portal for public visitors, hospital care teams,
                  administrators, and city health authorities.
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
                        ref={(element) => {
                          tabRefs.current[portalId] = element
                        }}
                        type="button"
                        role="tab"
                        id={`portal-tab-${portalId}`}
                        aria-selected={selected}
                        aria-controls={`portal-panel-${portalId}`}
                        tabIndex={selected ? 0 : -1}
                        className={`btn w-100 py-2 px-2 fw-semibold small caregrid-portal-tab ${
                          selected ? 'active' : ''
                        }`}
                        onClick={() => handleSelectPortal(portalId)}
                        onKeyDown={(event) =>
                          handlePortalTabKeyDown(event, portalId)
                        }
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

                {/* SIGN IN MODE (shared sign-in for all 3 portals) */}
                {activeMode === 'signin' && (
                  <>
                    {loginAlertMessage && (
                      <div
                        className={`alert ${
                          isInfoNotice
                            ? 'alert-info'
                            : errorType === 'network' ||
                                errorType === 'expired' ||
                                errorType === 'locked'
                              ? 'alert-warning'
                              : 'alert-danger'
                        } py-2 px-3 small`}
                        role={isInfoNotice ? 'status' : 'alert'}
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
                          onChange={updateFormField('loginUsername', {
                            clearLoginErrors: true,
                          })}
                          disabled={isLoading}
                          required
                        />
                      </div>

                      <PasswordField
                        key={`${activeContextKey}-${resetSeq}-login-password`}
                        id="login-password"
                        name="password"
                        label="Password"
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={updateFormField('loginPassword', {
                          clearLoginErrors: true,
                        })}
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
                      Your account determines your workspace after you sign in.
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
                          onChange={updateFormField('signupUsername', {
                            clearSignupErrors: true,
                          })}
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
                            if (signupCityCandidates.length > 0) {
                              setSignupCityCandidates([])
                            }
                            updateFormField('signupCity', {
                              clearSignupErrors: true,
                            })(event)
                          }}
                          disabled={isSigningUp}
                          required
                        />
                        {signupCityCandidates.length > 0 && (
                          <div
                            className="mt-2 p-2 rounded border border-warning-subtle bg-warning-subtle"
                            role="group"
                            aria-label="Choose city state"
                          >
                            <div className="small fw-semibold text-warning-emphasis mb-2">
                              Select which city and state you meant:
                            </div>
                            <div className="d-flex flex-wrap gap-2">
                              {signupCityCandidates.map((candidate) => (
                                <button
                                  key={candidate.cityId}
                                  type="button"
                                  className="btn btn-sm btn-warning fw-semibold text-start"
                                  onClick={() => {
                                    setSignupCityCandidates([])
                                    setFormState((prev) => ({
                                      ...syncFormContext(prev),
                                      signupCity: candidate.name,
                                      signupError: null,
                                    }))
                                  }}
                                >
                                  {candidate.name}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <PasswordField
                        key={`${activeContextKey}-${resetSeq}-signup-password`}
                        id="signup-password"
                        name="password"
                        label="Password"
                        autoComplete="new-password"
                        value={signupPassword}
                        onChange={updateFormField('signupPassword', {
                          clearSignupErrors: true,
                        })}
                        disabled={isSigningUp}
                        required
                      />

                      <PasswordField
                        key={`${activeContextKey}-${resetSeq}-signup-password-confirm`}
                        id="signup-password-confirm"
                        name="passwordConfirm"
                        label="Confirm Password"
                        autoComplete="new-password"
                        value={signupPasswordConfirm}
                        onChange={updateFormField('signupPasswordConfirm', {
                          clearSignupErrors: true,
                        })}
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
                      Public accounts are for finding hospitals and tracking OPD
                      tokens. No email or medical records are needed.
                    </p>
                  </>
                )}

                {/* STAFF / ADMIN -> 2-STEP INVITATION ONBOARDING */}
                {(activePortal === 'staff' || activePortal === 'admin') &&
                  activeMode === 'invite' && (
                    <div>
                      <p className="small text-secondary mb-3">
                        {portalMeta.inviteMessage}
                      </p>

                      {inviteNotice && (
                        <div
                          className="alert alert-info py-2 px-3 small"
                          role="status"
                          aria-live="polite"
                        >
                          {inviteNotice}
                        </div>
                      )}

                      {inviteError && (
                        <div
                          className={`alert ${
                            inviteErrorKind === 'warning'
                              ? 'alert-warning'
                              : 'alert-danger'
                          } py-2 px-3 small`}
                          role="alert"
                        >
                          {inviteError}
                        </div>
                      )}

                      {inviteStep === 1 ? (
                        <form onSubmit={handleRequestInviteCode} noValidate>
                          <h3 className="h6 fw-semibold text-dark mb-2">
                            Step 1 — Verify Your Invited Email
                          </h3>
                          <div className="mb-3">
                            <label
                              htmlFor="invite-code"
                              className="form-label fw-medium small text-dark mb-1"
                            >
                              Invitation Code
                            </label>
                            <input
                              id="invite-code"
                              name="invitationCode"
                              type="text"
                              className="form-control"
                              autoComplete="off"
                              spellCheck="false"
                              value={inviteCode}
                              onChange={updateFormField('inviteCode', {
                                clearInviteErrors: true,
                              })}
                              disabled={isSubmittingInvite}
                              required
                            />
                          </div>

                          <div className="mb-3">
                            <label
                              htmlFor="invite-email"
                              className="form-label fw-medium small text-dark mb-1"
                            >
                              Invited Email
                            </label>
                            <input
                              id="invite-email"
                              name="email"
                              type="email"
                              className="form-control"
                              autoComplete="email"
                              value={inviteEmail}
                              onChange={updateFormField('inviteEmail', {
                                clearInviteErrors: true,
                              })}
                              disabled={isSubmittingInvite}
                              required
                            />
                          </div>

                          <button
                            type="submit"
                            className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
                            disabled={isSubmittingInvite}
                          >
                            {isSubmittingInvite && (
                              <span
                                className="spinner-border spinner-border-sm"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {isSubmittingInvite
                                ? 'Sending code...'
                                : 'Send Verification Code'}
                            </span>
                          </button>
                        </form>
                      ) : (
                        <form onSubmit={handleRedeemInviteSubmit} noValidate>
                          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                            <h3 className="h6 fw-semibold text-dark mb-0">
                              Step 2 — Complete Account Setup
                            </h3>
                            <button
                              type="button"
                              className="btn btn-link btn-sm p-0 text-decoration-none"
                              onClick={handleBackToInviteStep1}
                              disabled={isSubmittingInvite}
                            >
                              Change code or email
                            </button>
                          </div>

                          <div className="mb-3">
                            <label
                              htmlFor="invite-verification-code"
                              className="form-label fw-medium small text-dark mb-1"
                            >
                              6-Digit Verification Code
                            </label>
                            <input
                              id="invite-verification-code"
                              name="verificationCode"
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              autoComplete="one-time-code"
                              className="form-control"
                              value={inviteVerificationCode}
                              onChange={updateFormField(
                                'inviteVerificationCode',
                                { clearInviteErrors: true }
                              )}
                              disabled={isSubmittingInvite}
                              required
                            />
                          </div>

                          <div className="mb-3">
                            <label
                              htmlFor="invite-username"
                              className="form-label fw-medium small text-dark mb-1"
                            >
                              Username
                            </label>
                            <input
                              id="invite-username"
                              name="username"
                              type="text"
                              maxLength={150}
                              autoComplete="username"
                              className="form-control"
                              value={inviteUsername}
                              onChange={updateFormField('inviteUsername', {
                                clearInviteErrors: true,
                              })}
                              disabled={isSubmittingInvite}
                              required
                            />
                          </div>

                          <PasswordField
                            key={`${activeContextKey}-${resetSeq}-${inviteStep}-invite-password`}
                            id="invite-password"
                            name="password"
                            label="Password"
                            autoComplete="new-password"
                            value={invitePassword}
                            onChange={updateFormField('invitePassword', {
                              clearInviteErrors: true,
                            })}
                            disabled={isSubmittingInvite}
                            required
                          />

                          <PasswordField
                            key={`${activeContextKey}-${resetSeq}-${inviteStep}-invite-password-confirm`}
                            id="invite-password-confirm"
                            name="passwordConfirm"
                            label="Confirm Password"
                            autoComplete="new-password"
                            value={invitePasswordConfirm}
                            onChange={updateFormField(
                              'invitePasswordConfirm',
                              { clearInviteErrors: true }
                            )}
                            disabled={isSubmittingInvite}
                            required
                          />

                          <button
                            type="submit"
                            className="btn btn-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2 mt-2"
                            disabled={isSubmittingInvite}
                          >
                            {isSubmittingInvite && (
                              <span
                                className="spinner-border spinner-border-sm"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {isSubmittingInvite
                                ? 'Completing setup...'
                                : 'Complete Registration'}
                            </span>
                          </button>
                        </form>
                      )}

                      <p className="text-secondary small mt-2 mb-0">
                        Your assigned role and hospital are determined solely by
                        your invitation.
                      </p>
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
                        to={GUEST_LINKS.browseHospitals}
                        className="btn btn-sm btn-outline-primary fw-semibold"
                      >
                        Browse Hospitals
                      </Link>
                      <Link
                        to={GUEST_LINKS.trackOpdToken}
                        className="btn btn-sm btn-outline-secondary fw-semibold"
                      >
                        Track OPD Token
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <p className="text-secondary small mt-3 mb-0 text-center">
          CareGrid Healthcare Network · Sessions stay private in this tab ·
          Fictional demonstration data
        </p>
      </main>
    </div>
  )
}

export default LoginPage
