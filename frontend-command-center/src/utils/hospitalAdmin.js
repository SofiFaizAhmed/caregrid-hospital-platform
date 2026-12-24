const DIGITS_ONLY_RE = /^\d+$/
const QUEUE_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/

export const MIN_OPD_WAIT_MINS = 0
export const MAX_OPD_WAIT_MINS = 1440

export function normalizeWhitespace(value) {
  if (typeof value !== 'string') {
    return ''
  }
  return value.trim().replace(/\s+/g, ' ')
}

function parseOpdWaitMins(raw) {
  if (typeof raw === 'boolean' || raw === null || raw === undefined) {
    return null
  }
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) {
      return null
    }
    return raw >= MIN_OPD_WAIT_MINS && raw <= MAX_OPD_WAIT_MINS ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || !DIGITS_ONLY_RE.test(trimmed)) {
      return null
    }
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) &&
      parsed >= MIN_OPD_WAIT_MINS &&
      parsed <= MAX_OPD_WAIT_MINS
      ? parsed
      : null
  }
  return null
}

/**
 * Validate editable hospital profile fields (emergencyPhone is read-only).
 */
export function validateHospitalProfileForm({
  name,
  area,
  city,
  avgOpdWaitMins,
}) {
  const errors = {}
  const cleanedName = normalizeWhitespace(name)
  const cleanedArea = normalizeWhitespace(area)
  const cleanedCity = normalizeWhitespace(city)
  const parsedWait = parseOpdWaitMins(avgOpdWaitMins)

  if (!cleanedName) {
    errors.name = 'Hospital name is required.'
  } else if (cleanedName.length > 200) {
    errors.name = 'Hospital name must be 200 characters or fewer.'
  }

  if (!cleanedArea) {
    errors.area = 'Area is required.'
  } else if (cleanedArea.length > 120) {
    errors.area = 'Area must be 120 characters or fewer.'
  }

  if (!cleanedCity) {
    errors.city = 'City is required.'
  } else if (cleanedCity.length > 120) {
    errors.city = 'City must be 120 characters or fewer.'
  }

  if (parsedWait === null) {
    errors.avgOpdWaitMins = `Estimated OPD wait must be a whole number between ${MIN_OPD_WAIT_MINS} and ${MAX_OPD_WAIT_MINS}.`
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    cleaned: {
      name: cleanedName,
      area: cleanedArea,
      city: cleanedCity,
      avgOpdWaitMins: parsedWait,
    },
  }
}

/**
 * Build a minimal PATCH payload containing ONLY changed allowlisted fields.
 * Never includes emergencyPhone, code, isActive, or publicStatusPaused.
 */
export function buildHospitalProfilePatch(original, form) {
  if (!original || !form) {
    return {}
  }
  const patch = {}

  const nextName = normalizeWhitespace(form.name)
  const origName = normalizeWhitespace(original.name)
  if (nextName !== origName) {
    patch.name = nextName
  }

  const nextArea = normalizeWhitespace(form.area)
  const origArea = normalizeWhitespace(original.area)
  if (nextArea !== origArea) {
    patch.area = nextArea
  }

  const nextCity = normalizeWhitespace(form.city)
  const origCity = normalizeWhitespace(original.city)
  if (nextCity !== origCity) {
    patch.city = nextCity
  }

  const nextWait = parseOpdWaitMins(form.avgOpdWaitMins)
  if (nextWait !== null && nextWait !== original.avgOpdWaitMins) {
    patch.avgOpdWaitMins = nextWait
  }

  return patch
}

/**
 * Validate new department / OPD queue creation form.
 */
export function validateNewDepartmentForm({ code, name }) {
  const cleanedCode = normalizeWhitespace(code).toUpperCase()
  const cleanedName = normalizeWhitespace(name)
  const errors = {}

  if (!cleanedCode) {
    errors.code = 'Department code is required.'
  } else if (!QUEUE_CODE_RE.test(cleanedCode)) {
    errors.code =
      'Code must start with a letter/number and use only A-Z, 0-9, hyphens, or underscores (max 32).'
  }

  if (!cleanedName) {
    errors.name = 'Department name is required.'
  } else if (cleanedName.length > 120) {
    errors.name = 'Department name must be 120 characters or fewer.'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    cleaned: {
      code: cleanedCode,
      name: cleanedName,
    },
  }
}

/**
 * Validate inline department rename value.
 */
export function validateDepartmentRename(name) {
  const cleanedName = normalizeWhitespace(name)
  if (!cleanedName) {
    return {
      valid: false,
      value: '',
      error: 'Department name is required.',
    }
  }
  if (cleanedName.length > 120) {
    return {
      valid: false,
      value: cleanedName,
      error: 'Department name must be 120 characters or fewer.',
    }
  }
  return {
    valid: true,
    value: cleanedName,
    error: null,
  }
}

/**
 * Sum today's unresolved token counts returned by GET .../opd-queues.
 */
export function getQueueUnresolvedCount(queue) {
  if (!queue || typeof queue !== 'object') {
    return 0
  }
  const fields = [
    queue.waitingCount,
    queue.calledCount,
    queue.inConsultationCount,
    queue.temporarilyUnavailableCount,
  ]
  return fields.reduce(
    (sum, n) => sum + (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0),
    0
  )
}
