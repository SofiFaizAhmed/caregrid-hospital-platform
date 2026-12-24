export const PORTAL_IDS = ['user', 'staff', 'admin']

export const PORTAL_MODES = {
  user: ['signin', 'signup'],
  staff: ['signin', 'invite'],
  admin: ['signin', 'invite'],
}

export const GUEST_LINKS = {
  browseHospitals: '/hospitals#city-selector',
  trackOpdToken: '/hospitals#opd-tracker-heading',
}

const PORTAL_META = {
  user: {
    id: 'user',
    label: 'User',
    heading: 'Patient & Public Portal',
    description:
      'Check live hospital bed availability, track OPD tokens, or save your preferred city.',
    badge: 'Public Access',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    secondaryToggleLabel: 'Create Account',
    secondaryMode: 'signup',
  },
  staff: {
    id: 'staff',
    label: 'Staff',
    heading: 'Hospital Staff Portal',
    description:
      'Sign in for triage nurses, doctors, and authorized clinical support staff.',
    badge: 'Hospital Staff',
    badgeClass:
      'bg-info-subtle text-info-emphasis border border-info-subtle',
    secondaryToggleLabel: 'Request Access Info',
    secondaryMode: 'invite',
    inviteTitle: 'Hospital Invitation Required',
    inviteMessage:
      'Hospital staff accounts require an invitation from your hospital administrator. Public sign-up is not available for clinical staff accounts.',
    inviteActionNote:
      'Ask your hospital administrator for an invitation, or return to Sign In if you already have an account.',
  },
  admin: {
    id: 'admin',
    label: 'Admin',
    heading: 'Administration & City Oversight',
    description:
      'Hospital Administrators and City Health Authorities sign in here and are taken directly to their assigned workspace.',
    badge: 'Admin & Authority',
    badgeClass:
      'bg-primary-subtle text-primary-emphasis border border-primary-subtle',
    secondaryToggleLabel: 'Request Access Info',
    secondaryMode: 'invite',
    inviteTitle: 'Authorized Approval Required',
    inviteMessage:
      'Administrator accounts are created through authorized CareGrid approval. Public sign-up is not available for administrator or city oversight accounts.',
    inviteActionNote:
      'Contact your CareGrid coordinator if you need access, or return to Sign In if you already have an account.',
  },
}

export function getAvailableModesForPortal(portal) {
  return PORTAL_MODES[portal] || PORTAL_MODES.user
}

export function getPortalMeta(portal) {
  return PORTAL_META[portal] || PORTAL_META.user
}

/**
 * Safely resolve ?portal= and ?mode= query params into a valid UI tab/mode.
 * UI selection never grants roles — server authentication remains authoritative.
 */
export function resolveInitialPortalState(search = '') {
  const params =
    search instanceof URLSearchParams
      ? search
      : new URLSearchParams(typeof search === 'string' ? search : '')

  const rawPortal = (params.get('portal') || '').trim().toLowerCase()
  const isKnownPortal = PORTAL_IDS.includes(rawPortal)
  if (!isKnownPortal) {
    return { portal: 'user', mode: 'signin' }
  }
  const portal = rawPortal

  const rawMode = (params.get('mode') || '').trim().toLowerCase()
  const allowedModes = getAvailableModesForPortal(portal)
  const mode = allowedModes.includes(rawMode) ? rawMode : 'signin'

  return { portal, mode }
}

/**
 * Strictly strip login credentials to { username, password } so UI portal
 * selection can never inject a role or privilege field into the auth request.
 */
export function buildLoginCredentialsPayload({ username, password }) {
  return {
    username: typeof username === 'string' ? username : '',
    password: typeof password === 'string' ? password : '',
  }
}

/**
 * Compute the next portal tab ID for WAI-ARIA tablist keyboard navigation.
 * Returns null for keys that should not move selection/focus.
 */
export function getNextPortalTabId(currentPortal, key) {
  const currentIndex = PORTAL_IDS.indexOf(currentPortal)
  const safeIndex = currentIndex === -1 ? 0 : currentIndex

  if (key === 'ArrowRight') {
    return PORTAL_IDS[(safeIndex + 1) % PORTAL_IDS.length]
  }
  if (key === 'ArrowLeft') {
    return PORTAL_IDS[(safeIndex - 1 + PORTAL_IDS.length) % PORTAL_IDS.length]
  }
  if (key === 'Home') {
    return PORTAL_IDS[0]
  }
  if (key === 'End') {
    return PORTAL_IDS[PORTAL_IDS.length - 1]
  }
  return null
}

/**
 * Initial clean form state for the unified login/onboarding page.
 */
export function createInitialPortalFormState({
  portal = 'user',
  mode = 'signin',
} = {}) {
  return {
    contextKey: `${portal}:${mode}`,
    portal,
    mode,
    resetSeq: 0,
    loginUsername: '',
    loginPassword: '',
    loginValidationError: null,
    loginNotice: null,
    signupUsername: '',
    signupCity: '',
    signupPassword: '',
    signupPasswordConfirm: '',
    signupError: null,
    signupErrorKind: 'error',
  }
}

/**
 * Reset sensitive inputs, errors, and password-visibility key when the user
 * switches portals (User / Staff / Admin) or modes (Sign In / Create Account /
 * Invitation), including browser Back/Forward navigation.
 */
export function resetFormForContextChange(
  currentState,
  { nextPortal, nextMode }
) {
  const nextContextKey = `${nextPortal}:${nextMode}`
  if (currentState.contextKey === nextContextKey) {
    return currentState
  }

  const switchingPortal = currentState.portal !== nextPortal
  const nextResetSeq = (currentState.resetSeq || 0) + 1

  if (switchingPortal) {
    return {
      ...createInitialPortalFormState({
        portal: nextPortal,
        mode: nextMode,
      }),
      resetSeq: nextResetSeq,
    }
  }

  return {
    ...currentState,
    contextKey: nextContextKey,
    portal: nextPortal,
    mode: nextMode,
    resetSeq: nextResetSeq,
    loginPassword: '',
    loginValidationError: null,
    loginNotice: null,
    signupPassword: '',
    signupPasswordConfirm: '',
    signupError: null,
    signupErrorKind: 'error',
  }
}
