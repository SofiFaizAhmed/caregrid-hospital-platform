const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TRACKING_CODE_RE = /^CG-[A-Z0-9]{4}-[A-Z0-9]{4}$/
const COMPACT_TRACKING_CODE_RE = /^CG([A-Z0-9]{4})([A-Z0-9]{4})$/
const TYPOGRAPHIC_DASHES_RE = /[\u2010-\u2015\u2212]/g

// Exact OpdToken.Status values from hospital-core-service/core/models.py.
const ACTIVE_POLL_STATUSES = new Set([
  'WAITING',
  'CALLED',
  'TEMPORARILY_UNAVAILABLE',
  'IN_CONSULTATION',
])

const TERMINAL_STATUSES = new Set(['COMPLETED', 'CANCELLED'])

export const TRACKING_CODE_FORMAT_ERROR =
  'Use the private code on your receipt, formatted CG-XXXX-XXXX.'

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
 * Classifies a token's serviceDate against today's UTC date.
 * Returns 'today', 'previous_day', or 'unverified' (missing/invalid/future).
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

export function isTerminalStatus(status) {
  const normalized = String(status ?? '').trim().toUpperCase()
  return TERMINAL_STATUSES.has(normalized)
}

export function canShowActiveInstructions(
  token,
  { connectionState = 'idle', todayUtc = getCurrentUtcDateString() } = {}
) {
  if (!token || connectionState !== 'live') {
    return false
  }
  if (getServiceDateState(token.serviceDate, todayUtc) !== 'today') {
    return false
  }
  const normalized = String(token.status ?? '').trim().toUpperCase()
  if (isTerminalStatus(normalized)) {
    return false
  }
  return ACTIVE_POLL_STATUSES.has(normalized)
}

export function shouldPollToken(
  token,
  {
    activeQuery = '',
    connectionState = 'idle',
    todayUtc = getCurrentUtcDateString(),
  } = {}
) {
  if (!activeQuery || !token || connectionState === 'error') {
    return false
  }
  if (getServiceDateState(token.serviceDate, todayUtc) !== 'today') {
    return false
  }
  const normalized = String(token.status ?? '').trim().toUpperCase()
  if (isTerminalStatus(normalized)) {
    return false
  }
  return ACTIVE_POLL_STATUSES.has(normalized)
}

export function getPositionMessage(
  token,
  { connectionState = 'idle', todayUtc = getCurrentUtcDateString() } = {}
) {
  if (!token) {
    return 'Queue position unavailable.'
  }

  const dateState = getServiceDateState(token.serviceDate, todayUtc)
  if (dateState === 'previous_day') {
    return 'Previous-day token — current queue position not shown.'
  }
  if (dateState === 'unverified') {
    return 'Service date unavailable — confirm with the hospital OPD desk.'
  }
  if (connectionState === 'stale') {
    return 'Status may be outdated — confirm with the hospital OPD desk.'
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

export function shouldInvalidateOnInputChange(activeQuery, rawInput) {
  if (!activeQuery) {
    return false
  }
  return normalizeTrackingCode(rawInput) !== activeQuery
}
