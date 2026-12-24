export const PORTAL_IDS = ['user', 'staff', 'admin']

export const PORTAL_MODES = {
  user: ['signin', 'signup'],
  staff: ['signin', 'invite'],
  admin: ['signin', 'invite'],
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
    secondaryToggleLabel: 'Hospital Invitation Signup',
    secondaryMode: 'invite',
    inviteTitle: 'Hospital Invitation Required',
    inviteMessage:
      'Hospital staff accounts cannot be self-registered publicly. Onboarding requires a single-use, expiring hospital-issued invitation validated by the server (coming in the next security step).',
    inviteActionNote:
      'Please contact your hospital administrator for access, or sign in with an existing fictional demo staff account.',
  },
  admin: {
    id: 'admin',
    label: 'Admin',
    heading: 'Administration & City Oversight',
    description:
      'Both Hospital Administrators and City Health Authorities sign in here and are automatically directed to their authorized workspace.',
    badge: 'Admin & Authority',
    badgeClass:
      'bg-primary-subtle text-primary-emphasis border border-primary-subtle',
    secondaryToggleLabel: 'Authorized Invitation',
    secondaryMode: 'invite',
    inviteTitle: 'Authorized Invitation Required',
    inviteMessage:
      'Administrator and city authority accounts cannot be created through public signup. Provisioning requires an authorized, single-use, server-validated invitation.',
    inviteActionNote:
      'Please contact your system owner for authorized provisioning, or sign in with an existing fictional demo admin account.',
  },
}

export const PORTAL_DEV_ACCOUNTS = {
  user: [],
  staff: [
    { username: 'nurse_hosp001', label: 'nurse_hosp001 (hosp-001)' },
    { username: 'nurse_hosp002', label: 'nurse_hosp002 (hosp-002)' },
  ],
  admin: [
    { username: 'admin_hosp001', label: 'admin_hosp001 (Hospital Admin)' },
    { username: 'city_admin', label: 'city_admin (City Authority)' },
  ],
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
