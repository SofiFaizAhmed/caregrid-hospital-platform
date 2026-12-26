export const TOKEN_POLL_INTERVAL_MS = 15_000

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Exact OpdToken.Status values from hospital-core-service/core/models.py.
const ACTIVE_POLL_STATUSES = new Set([
  'WAITING',
  'CALLED',
  'TEMPORARILY_UNAVAILABLE',
  'IN_CONSULTATION',
])

const TERMINAL_TOKEN_STATUSES = new Set(['COMPLETED', 'CANCELLED'])

const TOKEN_STATUS_META = {
  WAITING: {
    key: 'WAITING',
    label: 'Waiting',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
  },
  CALLED: {
    key: 'CALLED',
    label: 'Called',
    badgeClass:
      'bg-primary-subtle text-primary-emphasis border border-primary-subtle',
  },
  TEMPORARILY_UNAVAILABLE: {
    key: 'TEMPORARILY_UNAVAILABLE',
    label: 'Temporarily Unavailable',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
  },
  IN_CONSULTATION: {
    key: 'IN_CONSULTATION',
    label: 'In Consultation',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
  },
  COMPLETED: {
    key: 'COMPLETED',
    label: 'Completed',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
  },
  CANCELLED: {
    key: 'CANCELLED',
    label: 'Cancelled',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
  },
}

const UNKNOWN_TOKEN_STATUS_META = {
  key: 'UNKNOWN',
  label: 'Status Unknown',
  badgeClass:
    'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
}

const TOKEN_PRIORITY_META = {
  NORMAL: {
    label: 'Normal',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
  },
  URGENT: {
    label: 'Urgent',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
  },
  EMERGENCY: {
    label: 'Emergency',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
  },
}

export const TRACKING_CODE_FORMAT_ERROR =
  'Use the private code on your receipt, formatted CG-XXXX-XXXX.'

const TRACKING_CODE_RE = /^CG-[A-Z0-9]{4}-[A-Z0-9]{4}$/
const COMPACT_TRACKING_CODE_RE = /^CG([A-Z0-9]{4})([A-Z0-9]{4})$/
const TYPOGRAPHIC_DASHES_RE = /[\u2010-\u2015\u2212]/g

export function normalizeTrackingCode(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(TYPOGRAPHIC_DASHES_RE, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')

  if (!cleaned) {
    return ''
  }

  // Convert unambiguous pasted space-separated "CG AB12 CD34" -> "CG-AB12-CD34"
  const spaceParts = cleaned.split(' ')
  if (
    spaceParts.length === 3 &&
    spaceParts[0] === 'CG' &&
    /^[A-Z0-9]{4}$/.test(spaceParts[1]) &&
    /^[A-Z0-9]{4}$/.test(spaceParts[2])
  ) {
    return `CG-${spaceParts[1]}-${spaceParts[2]}`
  }

  // Convert unambiguous pasted missing-hyphen "CGAB12CD34" -> "CG-AB12-CD34"
  const compactMatch = COMPACT_TRACKING_CODE_RE.exec(cleaned)
  if (compactMatch) {
    return `CG-${compactMatch[1]}-${compactMatch[2]}`
  }

  return cleaned
}

export function validateTrackingCode(raw) {
  const normalizedCode = normalizeTrackingCode(raw)
  if (!normalizedCode || !TRACKING_CODE_RE.test(normalizedCode)) {
    return {
      valid: false,
      normalizedCode,
      error: TRACKING_CODE_FORMAT_ERROR,
    }
  }
  return {
    valid: true,
    normalizedCode,
    error: null,
  }
}

/**
 * Returns today's date in UTC as YYYY-MM-DD (matching Django's TIME_ZONE = 'UTC').
 *
 * Future policy note: if CareGrid later shifts to hospital-local service days
 * (for example, Asia/Kolkata instead of UTC), update this boundary and the
 * Django backend's service_date calculation together as one coordinated change.
 */
export function getCurrentUtcDateString(now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(dateObj.getTime())) {
    return new Date().toISOString().slice(0, 10)
  }
  return dateObj.toISOString().slice(0, 10)
}

function isValidIsoDateString(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  )
}

/**
 * Classifies a token's serviceDate strictly against today's UTC date.
 * Returns 'today', 'previous_day', or 'unverified' (missing, invalid, or future).
 */
export function getServiceDateState(
  serviceDate,
  todayUtc = getCurrentUtcDateString()
) {
  if (!isValidIsoDateString(serviceDate) || !isValidIsoDateString(todayUtc)) {
    return 'unverified'
  }
  if (serviceDate < todayUtc) {
    return 'previous_day'
  }
  if (serviceDate === todayUtc) {
    return 'today'
  }
  return 'unverified'
}

/**
 * Returns true when serviceDate is a valid YYYY-MM-DD strictly earlier than todayUtc.
 */
export function isPreviousDayToken(
  serviceDate,
  todayUtc = getCurrentUtcDateString()
) {
  return getServiceDateState(serviceDate, todayUtc) === 'previous_day'
}

export function isTerminalTokenStatus(status) {
  const normalized = String(status ?? '').trim().toUpperCase()
  return TERMINAL_TOKEN_STATUSES.has(normalized)
}

/**
 * Active consultation/action instructions may be shown ONLY when the snapshot is
 * live, from the verified current UTC service day, and in a known non-terminal status.
 */
export function canShowActiveInstructions(
  token,
  { viewStatus = 'idle', isPreviousDay, todayUtc = getCurrentUtcDateString() } = {}
) {
  if (!token || viewStatus !== 'live' || isPreviousDay === true) {
    return false
  }
  if (isPreviousDay === undefined) {
    if (getServiceDateState(token.serviceDate, todayUtc) !== 'today') {
      return false
    }
  }
  const normalized = String(token.status ?? '').trim().toUpperCase()
  if (isTerminalTokenStatus(normalized)) {
    return false
  }
  return ACTIVE_POLL_STATUSES.has(normalized)
}

/**
 * Stop auto-polling on terminal statuses, previous-day or unverified service dates,
 * 404 (not_found), and 429 (rate_limited). Continue polling active current-day tokens
 * during 'live', 'stale', or 'unavailable' states.
 */
export function shouldPollTokenStatus(
  token,
  { viewStatus = 'idle', isPreviousDay, todayUtc = getCurrentUtcDateString() } = {}
) {
  if (!token || isPreviousDay === true) {
    return false
  }
  if (isPreviousDay === undefined) {
    if (getServiceDateState(token.serviceDate, todayUtc) !== 'today') {
      return false
    }
  }
  if (
    viewStatus !== 'live' &&
    viewStatus !== 'stale' &&
    viewStatus !== 'unavailable'
  ) {
    return false
  }
  const normalized = String(token.status ?? '').trim().toUpperCase()
  if (isTerminalTokenStatus(normalized)) {
    return false
  }
  return ACTIVE_POLL_STATUSES.has(normalized)
}

export function getTokenStatusMeta(status) {
  const normalized = String(status ?? '').trim().toUpperCase()
  return TOKEN_STATUS_META[normalized] || UNKNOWN_TOKEN_STATUS_META
}

export function getTokenPriorityMeta(priority) {
  const normalized = String(priority ?? '').trim().toUpperCase()
  return (
    TOKEN_PRIORITY_META[normalized] || {
      label: normalized || 'Unknown',
      badgeClass:
        'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    }
  )
}

export function getTokenPositionMessage(
  token,
  {
    isStale = false,
    isPreviousDay,
    todayUtc = getCurrentUtcDateString(),
  } = {}
) {
  if (isPreviousDay === true) {
    return 'Previous-day token — current queue position not shown.'
  }
  if (token && isPreviousDay === undefined) {
    const dateState = getServiceDateState(token.serviceDate, todayUtc)
    if (dateState === 'previous_day') {
      return 'Previous-day token — current queue position not shown.'
    }
    if (dateState === 'unverified') {
      return 'Service date unavailable — confirm with the hospital OPD desk.'
    }
  }
  if (isStale) {
    return 'Status may be outdated — confirm with the hospital OPD desk.'
  }
  if (!token) {
    return 'Queue position unavailable.'
  }
  if (token.status === 'WAITING') {
    const rawAhead = token.patientsAhead
    if (
      rawAhead === null ||
      rawAhead === undefined ||
      typeof rawAhead === 'boolean' ||
      rawAhead === ''
    ) {
      return 'Queue position unavailable.'
    }
    const count = Number(rawAhead)
    if (!Number.isInteger(count) || count < 0) {
      return 'Queue position unavailable.'
    }
    if (count === 0) {
      return '0 patients ahead — you are next in line.'
    }
    return `${count} ${count === 1 ? 'patient' : 'patients'} ahead.`
  }
  if (token.status === 'CALLED') {
    return "It's your turn — please proceed to the consultation desk."
  }
  if (token.status === 'IN_CONSULTATION') {
    return 'Your consultation is in progress.'
  }
  if (token.status === 'TEMPORARILY_UNAVAILABLE') {
    return 'Temporarily unavailable — please check with the reception desk.'
  }
  if (token.status === 'COMPLETED') {
    return 'Visit completed.'
  }
  if (token.status === 'CANCELLED') {
    return 'Visit cancelled.'
  }
  return 'Queue position unavailable.'
}

export const INITIAL_TOKEN_FEED_STATE = Object.freeze({
  activeCode: '',
  // 'idle' | 'loading' | 'live' | 'stale' | 'not_found' | 'rate_limited' | 'unavailable'
  status: 'idle',
  token: null,
  lastCheckedAt: null,
  errorMessage: null,
  isRefreshing: false,
  hasLiveToken: false,
  requestSeq: 0,
})

export function beginTokenLookup(
  state,
  { requestId, trackingCode, isBackground = false }
) {
  const normalized = normalizeTrackingCode(trackingCode)
  if (!normalized) {
    return {
      ...INITIAL_TOKEN_FEED_STATE,
      requestSeq: requestId,
    }
  }

  const isSameCode = normalized === state.activeCode
  if (!isSameCode) {
    // Switching token clears old details immediately so stale data never bleeds across codes.
    return {
      activeCode: normalized,
      status: 'loading',
      token: null,
      lastCheckedAt: null,
      errorMessage: null,
      isRefreshing: false,
      hasLiveToken: false,
      requestSeq: requestId,
    }
  }

  if (isBackground && state.hasLiveToken) {
    return {
      ...state,
      requestSeq: requestId,
      isRefreshing: true,
    }
  }

  return {
    ...state,
    requestSeq: requestId,
    status: state.hasLiveToken ? state.status : 'loading',
    errorMessage: null,
    isRefreshing: state.hasLiveToken,
  }
}

export function applyTokenSuccess(
  state,
  { requestId, trackingCode, payload, checkedAt }
) {
  const normalized = normalizeTrackingCode(trackingCode)
  if (requestId !== state.requestSeq || normalized !== state.activeCode) {
    return state
  }

  return {
    ...state,
    status: 'live',
    token: payload,
    lastCheckedAt: checkedAt,
    errorMessage: null,
    isRefreshing: false,
    hasLiveToken: true,
  }
}

export function applyTokenFailure(
  state,
  { requestId, trackingCode, errorType, errorMessage }
) {
  const normalized = normalizeTrackingCode(trackingCode)
  if (requestId !== state.requestSeq || normalized !== state.activeCode) {
    return state
  }

  const message =
    errorMessage ||
    'Live token lookup is currently unavailable. Please check with the hospital reception desk.'

  if (errorType === 'not_found') {
    return {
      ...state,
      status: 'not_found',
      token: null,
      lastCheckedAt: null,
      errorMessage: message,
      isRefreshing: false,
      hasLiveToken: false,
    }
  }

  if (errorType === 'rate_limit') {
    return {
      ...state,
      status: 'rate_limited',
      errorMessage: message,
      isRefreshing: false,
      // Keep last known snapshot only as outdated (active instructions suppressed, polling paused).
      token: state.hasLiveToken ? state.token : null,
    }
  }

  if (state.hasLiveToken) {
    return {
      ...state,
      status: 'stale',
      errorMessage: message,
      isRefreshing: false,
    }
  }

  return {
    ...state,
    status: 'unavailable',
    token: null,
    errorMessage: message,
    isRefreshing: false,
  }
}

export function clearTokenLookup(state) {
  return {
    ...INITIAL_TOKEN_FEED_STATE,
    requestSeq: state.requestSeq + 1,
  }
}

/**
 * Immediately clear any active visit, instructions, errors, and polling if
 * the user edits the tracking code input to a different value without submitting.
 */
export function invalidateOnInputChange(state, rawInput) {
  if (!state.activeCode && !state.token && !state.errorMessage) {
    return state
  }
  const normalizedInput = normalizeTrackingCode(rawInput)
  if (state.activeCode && normalizedInput === state.activeCode) {
    return state
  }
  return clearTokenLookup(state)
}

export function tokenFeedReducer(state, action) {
  switch (action.type) {
    case 'LOOKUP_START':
      return beginTokenLookup(state, action)
    case 'LOOKUP_SUCCESS':
      return applyTokenSuccess(state, action)
    case 'LOOKUP_FAILURE':
      return applyTokenFailure(state, action)
    case 'INPUT_CHANGED':
      return invalidateOnInputChange(state, action.rawInput)
    case 'CLEAR':
      return clearTokenLookup(state)
    default:
      return state
  }
}

export function formatTokenTimestamp(isoString) {
  if (!isoString) {
    return null
  }
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
