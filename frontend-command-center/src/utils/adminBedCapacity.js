export const MAX_ADD_BEDS_QUANTITY = 50

const DIGITS_ONLY_RE = /^\d+$/

/**
 * Strictly validate bulk bed addition quantity as an integer in 1..50.
 * Rejects booleans, decimals, blanks, negatives, junk strings, and values > 50.
 */
export function validateAddBedsQuantity(raw) {
  if (typeof raw === 'boolean' || raw === null || raw === undefined) {
    return {
      valid: false,
      value: null,
      error: `Enter a whole number between 1 and ${MAX_ADD_BEDS_QUANTITY}.`,
    }
  }

  let parsed = null
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) {
      return {
        valid: false,
        value: null,
        error: `Enter a whole number between 1 and ${MAX_ADD_BEDS_QUANTITY}.`,
      }
    }
    parsed = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || !DIGITS_ONLY_RE.test(trimmed)) {
      return {
        valid: false,
        value: null,
        error: `Enter a whole number between 1 and ${MAX_ADD_BEDS_QUANTITY}.`,
      }
    }
    parsed = Number(trimmed)
  } else {
    return {
      valid: false,
      value: null,
      error: `Enter a whole number between 1 and ${MAX_ADD_BEDS_QUANTITY}.`,
    }
  }

  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ADD_BEDS_QUANTITY) {
    return {
      valid: false,
      value: null,
      error: `Quantity must be between 1 and ${MAX_ADD_BEDS_QUANTITY} beds per batch.`,
    }
  }

  return { valid: true, value: parsed, error: null }
}

/**
 * Keep the existing Idempotency-Key when retrying the exact same (wardId, quantity).
 * Rotate to a fresh key whenever wardId or quantity changes after a failed attempt.
 */
export function shouldRotateBedAddKey({
  previousKey,
  lastSubmittedParams,
  currentParams,
  hadError,
}) {
  if (!previousKey) {
    return true
  }
  if (!hadError || !lastSubmittedParams || !currentParams) {
    return false
  }
  return (
    String(lastSubmittedParams.wardId ?? '') !==
      String(currentParams.wardId ?? '') ||
    Number(lastSubmittedParams.quantity) !== Number(currentParams.quantity)
  )
}

function toSafeNonNegativeInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0
  }
  return Math.floor(value)
}

/**
 * Return separated capacity counts with zero NaNs.
 * Never merges pendingCount into operationalCapacity.
 */
export function formatCapacitySummary(summary) {
  if (!summary || typeof summary !== 'object') {
    return {
      physicalCapacity: 0,
      operationalCapacity: 0,
      availableCount: 0,
      pendingCount: 0,
    }
  }
  return {
    physicalCapacity: toSafeNonNegativeInt(summary.physicalCapacity),
    operationalCapacity: toSafeNonNegativeInt(summary.operationalCapacity),
    availableCount: toSafeNonNegativeInt(summary.availableCount),
    pendingCount: toSafeNonNegativeInt(summary.pendingCount),
  }
}

function formatMetadataValue(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) =>
        item === null || item === undefined
          ? ''
          : typeof item === 'object'
            ? JSON.stringify(item)
            : String(item)
      )
      .filter(Boolean)
    return items.length > 0 ? items.join(', ') : 'none'
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no'
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return '[object]'
    }
  }
  return String(value)
}

/**
 * Safely render non-PII allowlisted audit metadata into readable text.
 */
export function formatAuditMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return '—'
  }
  const entries = Object.entries(metadata)
  if (entries.length === 0) {
    return '—'
  }
  const parts = []
  for (const [key, rawValue] of entries) {
    const formatted = formatMetadataValue(rawValue)
    if (formatted !== null) {
      parts.push(`${key}: ${formatted}`)
    }
  }
  return parts.length > 0 ? parts.join(' · ') : '—'
}
