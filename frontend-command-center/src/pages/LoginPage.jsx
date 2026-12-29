import { quickPractice } from '../utils/practice.js'
import PracticeLogin from '../components/PracticeLogin.jsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import CareGridHeader from '../components/CareGridHeader.jsx'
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
  getAvailableModesForPortal,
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
  const [usePassword, setUsePassword] = useState(false)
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

  const showPractice = quickPractice && !usePassword && !loginNotice && activeMode === 'signin'
  const loginAlertMessage = loginValidationError || (errorType === 'credentials'
    ? showPractice
      ? 'Reopen the current local preview and choose a practice account again.'
      : 'Check your username and password. Staff and admins need an assigned account.'
    : error) || loginNotice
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
    setUsePassword(false)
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

  function handleSignInSubmit(event) {
    event.preventDefault()

    if (!loginUsername.trim() || !loginPassword) {
      setFormState((prev) => ({
        ...syncFormContext(prev),
        loginValidationError: 'Enter both your username and password.',
        loginNotice: null,
      }))
      return
    }

    startLogin(buildLoginCredentialsPayload({
      username: loginUsername,
      password: loginPassword,
    }))
  }

  async function startLogin(credentials) {
    const attemptId = ++attemptRef.current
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
      <CareGridHeader showTrackOpd />

      <main className="flex-grow-1 d-flex flex-column justify-content-center align-items-center caregrid-auth-shell">
        <div className="card shadow-sm bg-white caregrid-auth-card caregrid-auth-card-body">
          {/* Three Portal Tabs */}
          <div
            className="row g-2 caregrid-auth-tablist"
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
            <div className="caregrid-auth-intro">
              <h1 className="h4 fw-bold caregrid-navy mb-1 caregrid-auth-heading">
                {portalMeta.heading}
              </h1>
              <p className="text-secondary small mb-0 caregrid-auth-copy">
                {showPractice ? {
                  user: 'Explore hospitals and follow a sample ambulance request.',
                  staff: 'Choose a practice shift to manage beds, queues and requests.',
                  admin: 'Choose a city to manage practice resources across its hospitals.',
                }[activePortal] : portalMeta.description}
              </p>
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

                {showPractice ? (
                  <PracticeLogin key={activePortal} portal={activePortal} busy={isLoading} onOpen={startLogin} />
                ) : (
                  <form onSubmit={handleSignInSubmit} noValidate>
                    <div className="caregrid-auth-field">
                      <label
                        htmlFor="login-username"
                        className="form-label fw-medium small caregrid-navy mb-1"
                      >
                        Username
                      </label>
                      <input
                        id="login-username"
                        autoCapitalize="none"
                        spellCheck={false}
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
                )}

                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 caregrid-auth-actions caregrid-auth-hint">
                  {getAvailableModesForPortal(portalMeta.id).includes(portalMeta.secondaryMode) && (
                    <button
                      type="button"
                      className="btn btn-link btn-sm p-0 fw-semibold text-decoration-none caregrid-teal-link caregrid-auth-hint"
                      onClick={() => handleSelectMode(portalMeta.secondaryMode)}
                    >
                      {portalMeta.secondaryToggleLabel}
                    </button>
                  )}
                  {quickPractice && (
                    <button type="button" disabled={isLoading}
                      className="btn btn-link btn-sm p-0 fw-semibold text-decoration-none caregrid-teal-link caregrid-auth-hint"
                      onClick={() => {
                        setUsePassword(showPractice)
                        dispatch(clearAuthError())
                        setFormState(prev => ({ ...syncFormContext(prev), loginPassword: '',
                          loginValidationError: null, loginNotice: null }))
                      }}>
                      {showPractice ? 'Sign in with password' : 'Use practice account'}
                    </button>
                  )}
                </div>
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

                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3">
                      <button
                        type="button"
                        className="btn btn-link btn-sm p-0 fw-semibold text-decoration-none caregrid-teal-link"
                        onClick={() => handleSelectMode('signin')}
                      >
                        Back to Sign In
                      </button>
                      <span className="text-secondary small">
                        No email or medical records needed
                      </span>
                    </div>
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

                      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3">
                        <button
                          type="button"
                          className="btn btn-link btn-sm p-0 fw-semibold text-decoration-none caregrid-teal-link"
                          onClick={() => handleSelectMode('signin')}
                        >
                          Back to Sign In
                        </button>
                        <span className="text-secondary small">
                          Role set by invitation
                        </span>
                      </div>
                    </div>
                  )}

            {/* Direct No-Login Guest Actions (User portal) */}
            {activePortal === 'user' && (
              <div className="caregrid-auth-guest border-top d-flex flex-wrap align-items-center justify-content-between gap-2 small caregrid-auth-hint">
                <span className="text-secondary">Continue as guest:</span>
                <div className="d-flex flex-wrap gap-3">
                  <Link
                    to={GUEST_LINKS.browseHospitals}
                    className="fw-semibold text-decoration-none caregrid-teal-link"
                  >
                    Browse Hospitals
                  </Link>
                  <Link
                    to={GUEST_LINKS.trackOpdToken}
                    className="fw-semibold text-decoration-none caregrid-teal-link"
                  >
                    Track OPD Token
                  </Link>
                </div>
              </div>
            )}
          </div>

          <div
            className="alert alert-warning small caregrid-auth-demo-note"
            role="note"
          >
            <strong className="caregrid-navy">Practice accounts only.</strong>{' '}
            Beds and queues are simulated. Use fictional details only. This site cannot request emergency care.
          </div>
        </div>
      </main>
    </div>
  )
}

export default LoginPage
