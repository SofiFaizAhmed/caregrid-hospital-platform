import { publishChange, writeTopic } from '../utils/feedChanges.js'
import { buildInviteRedemptionPayload } from '../utils/authPortal.js'
import { quickPractice } from '../utils/practice.js'
import {
  canFetchCityAvailability,
  normalizeCityName,
} from '../utils/cityHospitalFeed.js'
import { normalizeTrackingCode } from '../utils/tokenTracker.js'

const RAW_API_BASE_URL =
  import.meta.env?.VITE_API_BASE_URL || 'http://localhost:8000'

export const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, '')

export class ApiError extends Error {
  constructor(
    message,
    { status = 0, type = 'server', code = null, candidates = null } = {}
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.type = type
    this.code = code
    this.candidates = candidates
  }
}

async function parseJsonSafely(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function requestJsonWithMeta(path, options = {}) {
  const url = `${API_BASE_URL}${path}`
  let response

  try {
    response = await fetch(url, options)
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }
    throw new ApiError(
      import.meta.env?.DEV
        ? 'CareGrid could not connect. Check the local API server and the allowed browser address.'
        : 'CareGrid could not connect. Check your connection and try again.',
      { status: 0, type: 'network' }
    )
  }

  const data = await parseJsonSafely(response)

  if (!response.ok) {
    const detail =
      data && typeof data.detail === 'string' ? data.detail : null

    if (response.status === 400) {
      throw new ApiError(
        detail || 'Please check the submitted details and try again.',
        {
          status: 400,
          type: 'validation',
          code: data && typeof data.code === 'string' ? data.code : null,
          candidates:
            data && Array.isArray(data.candidates) ? data.candidates : null,
        }
      )
    }

    if (response.status === 401) {
      throw new ApiError(
        detail || 'Invalid username or password. Please verify your credentials.',
        { status: 401, type: 'credentials' }
      )
    }

    if (response.status === 404) {
      throw new ApiError(
        detail || 'Requested resource was not found.',
        { status: 404, type: 'not_found' }
      )
    }

    if (response.status === 409) {
      throw new ApiError(
        detail || 'This bed was just updated by another clinician.',
        { status: 409, type: 'conflict' }
      )
    }

    if (response.status === 429) {
      throw new ApiError(
        detail || 'Too many requests. Please wait a moment and try again.',
        { status: 429, type: 'rate_limit' }
      )
    }

    throw new ApiError(
      detail ||
        `CareGrid Core API returned HTTP ${response.status} (${response.statusText || 'request failed'}).`,
      { status: response.status, type: 'server' }
    )
  }

  publishChange(writeTopic(path, options.method, data))
  return { data, status: response.status }
}

async function requestJson(path, options = {}) {
  const { data } = await requestJsonWithMeta(path, options)
  return data
}

/**
 * Authenticate staff credentials via SimpleJWT token obtain endpoint.
 * Returns { access, refresh }.
 */
export async function loginStaff(username, password) {
  return requestTokens('/api/core/auth/login', { username, password })
}

export async function loginPracticeAccount(username) {
  if (!quickPractice) throw new ApiError('Start the local preview to use a practice account.')
  return requestTokens('/api/core/practice/sign-in', { username })
}

async function requestTokens(path, credentials) {
  const data = await requestJson(path, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(credentials),
  })

  if (
    !data ||
    typeof data.access !== 'string' ||
    typeof data.refresh !== 'string'
  ) {
    throw new ApiError(
      'Authentication server returned an unexpected token response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Self-register a non-staff PUBLIC_USER account.
 * Sends strictly the 4 allowlisted fields (never role/hospital/flags).
 */
export async function signupPublicUser({
  username,
  password,
  passwordConfirm,
  city,
}) {
  const data = await requestJson('/api/core/auth/signup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      username,
      password,
      passwordConfirm,
      city,
    }),
  })

  if (!data || typeof data.username !== 'string' || data.role !== 'PUBLIC_USER') {
    throw new ApiError(
      'Sign-up server returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch the authenticated user's server-verified profile.
 * Returns { username, role, hospitalCode, savedCity }.
 */
export async function fetchCurrentStaff(accessToken) {
  const data = await requestJson('/api/core/auth/me', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  })

  if (!data || typeof data.username !== 'string') {
    throw new ApiError(
      'Staff profile endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return {
    username: data.username,
    role: data.role ?? null,
    hospitalCode: data.hospitalCode ?? null,
    savedCity: data.savedCity ?? null,
    ...(data.managedCityId ? { managedCityId: data.managedCityId } : {}),
  }
}

/**
 * Fetch individual beds for one hospital (strictly scoped server-side by JWT/RBAC).
 * Returns { hospitalCode, beds }.
 */
export async function fetchHospitalBeds(hospitalCode, accessToken, signal) {
  const encodedCode = encodeURIComponent(hospitalCode)
  const data = await requestJson(`/api/core/hospitals/${encodedCode}/beds`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    signal,
  })

  if (!data || !Array.isArray(data.beds)) {
    throw new ApiError(
      'Hospital beds endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch sorted, distinct cities that currently have active hospitals.
 * Returns { cities: string[], cityOptions: Array<{ cityId, name, state }> }.
 */
export async function fetchPublicCities({ signal } = {}) {
  const data = await requestJson('/api/core/public/cities', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    signal,
  })

  if (!data || !Array.isArray(data.cities)) {
    throw new ApiError(
      'Public cities endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  const cityOptions = Array.isArray(data.cityOptions)
    ? data.cityOptions
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof item.cityId === 'string' &&
            typeof item.name === 'string'
        )
        .map((item) => ({
          cityId: item.cityId,
          name: item.name,
          state: typeof item.state === 'string' ? item.state : '',
        }))
    : []

  return {
    ...data,
    cities: data.cities,
    cityOptions,
  }
}

/**
 * Fetch live city-filtered hospital bed availability.
 * Throws before making any HTTP request if city is blank/whitespace-only.
 */
export async function fetchPublicCityAvailability(city, { signal } = {}) {
  if (!canFetchCityAvailability(city)) {
    throw new ApiError('Select a city before loading hospital availability.', {
      status: 0,
      type: 'validation',
    })
  }

  const normalized = normalizeCityName(city)
  const query = encodeURIComponent(normalized)
  const data = await requestJson(
    `/api/core/public/city-availability?city=${query}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal,
    }
  )

  if (
    !data ||
    typeof data !== 'object' ||
    (data.updatedAt !== null && typeof data.updatedAt !== 'string') ||
    !Array.isArray(data.hospitals)
  ) {
    throw new ApiError(
      'City availability endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch zero-PII live OPD token status by tracking code.
 * Throws locally before making any HTTP request if trackingCode is blank.
 */
export async function fetchPublicTokenStatus(trackingCode, { signal } = {}) {
  const normalized = normalizeTrackingCode(trackingCode)
  if (!normalized) {
    throw new ApiError('Enter a tracking code before checking token status.', {
      status: 0,
      type: 'validation',
    })
  }

  const data = await requestJson('/api/core/public/tokens/lookup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ trackingCode: normalized }),
    signal,
  })

  if (
    !data ||
    typeof data.trackingCode !== 'string' ||
    typeof data.displayNumber !== 'string' ||
    typeof data.status !== 'string'
  ) {
    throw new ApiError(
      'Token lookup endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch public citywide hospital availability totals for CITY_AUTHORITY oversight.
 * Returns { updatedAt, hospitals }.
 */
export async function fetchCityAvailability(signal) {
  const data = await requestJson('/api/core/public/city-availability', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    signal,
  })

  if (
    !data ||
    typeof data !== 'object' ||
    (data.updatedAt !== null && typeof data.updatedAt !== 'string') ||
    !Array.isArray(data.hospitals)
  ) {
    throw new ApiError(
      'City availability endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Atomically place a 15-minute hold on an available or expired-hold bed.
 * Returns { id, bedNumber, wardName, wardType, status, heldBy, holdExpiresAt, version }.
 */
export async function holdHospitalBed(bedId, accessToken) {
  const encodedId = encodeURIComponent(bedId)
  const data = await requestJson(`/api/core/beds/${encodedId}/hold`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  })

  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string') {
    throw new ApiError(
      'Bed hold endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Release a HELD bed back to AVAILABLE (owner, HOSPITAL_ADMIN, or expired hold).
 */
export async function releaseBedHold(bedId, accessToken) {
  const encodedId = encodeURIComponent(bedId)
  const data = await requestJson(`/api/core/beds/${encodedId}/release-hold`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  })

  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string') {
    throw new ApiError(
      'Release hold endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Transition an OCCUPIED bed to CLEANING with explicit version and admission preconditions.
 */
export async function dischargeBed({
  bedId,
  expectedBedVersion,
  admissionId = null,
  noActiveAdmissionConfirmed = false,
  accessToken,
}) {
  const encodedId = encodeURIComponent(bedId)
  const body = {
    expectedBedVersion,
    admissionId: admissionId ?? null,
  }
  if (admissionId == null && noActiveAdmissionConfirmed) {
    body.noActiveAdmissionConfirmed = true
  }

  const data = await requestJson(`/api/core/beds/${encodedId}/discharge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })

  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string') {
    throw new ApiError(
      'Discharge endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Transition a CLEANING bed back to AVAILABLE after explicit staff attestation.
 */
export async function markBedReady({
  bedId,
  cleaningConfirmed,
  staffAndEquipmentReady,
  accessToken,
}) {
  const encodedId = encodeURIComponent(bedId)
  const data = await requestJson(`/api/core/beds/${encodedId}/mark-ready`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      cleaningConfirmed,
      staffAndEquipmentReady,
    }),
  })

  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string') {
    throw new ApiError(
      'Mark ready endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Pause or resume a hospital's public bed availability feed.
 */
export async function updateHospitalPublicVisibility({
  hospitalCode,
  paused,
  reason = '',
  accessToken,
}) {
  const encodedCode = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedCode}/public-visibility`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        paused,
        reason,
      }),
    }
  )

  if (!data || typeof data.publicStatusPaused !== 'boolean') {
    throw new ApiError(
      'Public visibility endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Idempotently admit a patient onto an available, own-held, or expired-hold bed.
 * Returns the admission JSON plus `replayed: true` when the server responds 200 OK.
 */
export async function admitPatient({
  bedId,
  patientReference,
  idempotencyKey,
  accessToken,
}) {
  const { data, status } = await requestJsonWithMeta('/api/core/admissions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      bedId,
      patientReference,
    }),
  })

  if (!data || typeof data.id !== 'string' || typeof data.bedId !== 'string') {
    throw new ApiError(
      'Admissions endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return {
    ...data,
    replayed: status === 200,
  }
}

/**
 * Exchange a valid refresh JWT for a fresh access JWT (and optional rotated refresh JWT).
 * Returns { access, refresh }.
 */
export async function refreshAccessToken(refreshToken) {
  const data = await requestJson('/api/core/auth/refresh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ refresh: refreshToken }),
  })

  if (!data || typeof data.access !== 'string') {
    throw new ApiError(
      'Token refresh endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return {
    access: data.access,
    refresh: typeof data.refresh === 'string' ? data.refresh : null,
  }
}

/**
 * Fetch all OPD queues and live today counts for a hospital.
 * Returns { hospitalCode, serviceDate, queues }.
 */
export async function fetchHospitalOpdQueues(hospitalCode, accessToken, signal) {
  const encodedCode = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedCode}/opd-queues`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }
  )

  if (!data || !Array.isArray(data.queues)) {
    throw new ApiError(
      'OPD queues endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch ordered staff token list for a single OPD queue.
 * Returns { queueId, queueCode, queueName, hospitalCode, serviceDate, tokens }.
 */
export async function fetchQueueTokens(queueId, accessToken, signal) {
  const encodedId = encodeURIComponent(queueId)
  const data = await requestJson(`/api/core/opd-queues/${encodedId}/tokens`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    signal,
  })

  if (!data || !Array.isArray(data.tokens)) {
    throw new ApiError(
      'OPD tokens endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Issue a new sequential OPD token inside a queue.
 */
export async function issueOpdToken({
  queueId,
  patientReference,
  priority,
  accessToken,
}) {
  const encodedId = encodeURIComponent(queueId)
  const data = await requestJson(`/api/core/opd-queues/${encodedId}/tokens`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      patientReference,
      priority,
    }),
  })

  if (!data || typeof data.id !== 'string' || typeof data.trackingCode !== 'string') {
    throw new ApiError(
      'Issue token endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Atomically call the highest-priority WAITING token for today in a queue.
 */
export async function callNextOpdToken(queueId, accessToken) {
  const encodedId = encodeURIComponent(queueId)
  const data = await requestJson(
    `/api/core/opd-queues/${encodedId}/call-next`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    }
  )

  if (!data || typeof data.id !== 'string' || typeof data.displayNumber !== 'string') {
    throw new ApiError(
      'Call next endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Atomically update an OPD token's status and/or priority.
 */
export async function updateOpdToken({
  tokenId,
  status,
  priority,
  accessToken,
}) {
  const encodedId = encodeURIComponent(tokenId)
  const body = {}
  if (status !== undefined) {
    body.status = status
  }
  if (priority !== undefined) {
    body.priority = priority
  }

  const data = await requestJson(`/api/core/opd-tokens/${encodedId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })

  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string') {
    throw new ApiError(
      'Update token endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Preview bulk PENDING_CHECK bed creation for a ward (dryRun: true, no Idempotency-Key).
 */
export async function previewAddBeds({
  hospitalCode,
  wardId,
  quantity,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const encodedWard = encodeURIComponent(wardId)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/wards/${encodedWard}/beds`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        quantity,
        dryRun: true,
      }),
      signal,
    }
  )

  if (!data || !Array.isArray(data.proposedBedNumbers)) {
    throw new ApiError(
      'Add beds preview endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Idempotently create PENDING_CHECK beds for a ward (HOSPITAL_ADMIN only).
 * Returns response JSON plus `replayed: true` when the server responds 200 OK.
 */
export async function createPendingBeds({
  hospitalCode,
  wardId,
  quantity,
  idempotencyKey,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const encodedWard = encodeURIComponent(wardId)
  const { data, status } = await requestJsonWithMeta(
    `/api/core/hospitals/${encodedHospital}/wards/${encodedWard}/beds`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        quantity,
        dryRun: false,
      }),
      signal,
    }
  )

  if (!data || !Array.isArray(data.bedNumbers)) {
    throw new ApiError(
      'Add beds endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return {
    ...data,
    replayed: status === 200 || Boolean(data.replayed),
  }
}

/**
 * Fetch read-only hospital-scoped audit events (HOSPITAL_ADMIN only).
 * Returns { hospitalCode, count, events }.
 */
export async function fetchHospitalAuditEvents({
  hospitalCode,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/audit-events`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }
  )

  if (!data || !Array.isArray(data.events)) {
    throw new ApiError(
      'Audit events endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Fetch hospital profile details for HOSPITAL_ADMIN settings.
 */
export async function fetchHospitalProfile({
  hospitalCode,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/profile`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }
  )

  if (!data || typeof data.code !== 'string' || typeof data.name !== 'string') {
    throw new ApiError(
      'Hospital profile endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Update allowlisted hospital profile fields (HOSPITAL_ADMIN only).
 */
export async function updateHospitalProfile({
  hospitalCode,
  payload,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/profile`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
      signal,
    }
  )

  if (!data || typeof data.code !== 'string' || typeof data.name !== 'string') {
    throw new ApiError(
      'Hospital profile update returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * List departments / OPD queues for a hospital (reuses GET .../opd-queues).
 */
export async function fetchHospitalDepartments({
  hospitalCode,
  accessToken,
  signal,
}) {
  return fetchHospitalOpdQueues(hospitalCode, accessToken, signal)
}

/**
 * Create a new department / OPD queue (reuses POST .../opd-queues, HOSPITAL_ADMIN only).
 */
export async function createHospitalDepartment({
  hospitalCode,
  code,
  name,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/opd-queues`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ code, name }),
      signal,
    }
  )

  if (!data || typeof data.id !== 'string' || typeof data.code !== 'string') {
    throw new ApiError(
      'Create department endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Rename or safely activate/deactivate a hospital department / OPD queue.
 */
export async function updateHospitalDepartment({
  hospitalCode,
  queueId,
  payload,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const encodedQueue = encodeURIComponent(queueId)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/opd-queues/${encodedQueue}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
      signal,
    }
  )

  if (!data || typeof data.id !== 'string' || typeof data.code !== 'string') {
    throw new ApiError(
      'Update department endpoint returned an unexpected response.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Step 1 of staff/admin invitation onboarding: request a 6-digit email
 * ownership verification code (never returns the code in the response).
 */
export async function requestInvitationEmailVerification({
  invitationCode,
  email,
  signal,
}) {
  const data = await requestJson('/api/core/auth/signup/invite/verify-email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      invitationCode:
        typeof invitationCode === 'string' ? invitationCode.trim() : '',
      email: typeof email === 'string' ? email.trim().toLowerCase() : '',
    }),
    signal,
  })

  if (!data || typeof data.message !== 'string') {
    throw new ApiError(
      'Unable to send verification code right now. Please try again.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Step 2 of staff/admin invitation onboarding: redeem strictly with the
 * 5 allowed fields (never sends role or hospitalCode).
 */
export async function redeemStaffInvitation({
  invitationCode,
  email,
  verificationCode,
  username,
  password,
  signal,
}) {
  const payload = buildInviteRedemptionPayload({
    invitationCode,
    email,
    verificationCode,
    username,
    password,
  })

  const data = await requestJson('/api/core/auth/signup/invite', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  })

  if (!data || typeof data.username !== 'string') {
    throw new ApiError(
      'Unable to complete registration right now. Please try again.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * List masked staff invitations for a hospital (HOSPITAL_ADMIN only).
 */
export async function listHospitalInvitations({
  hospitalCode,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/invitations`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }
  )

  if (!data || !Array.isArray(data.invitations)) {
    throw new ApiError(
      'Unable to load hospital invitations right now.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Create a TRIAGE_NURSE or DOCTOR invitation (HOSPITAL_ADMIN only).
 * Returns safe metadata plus one-time invitationCode.
 */
export async function createHospitalInvitation({
  hospitalCode,
  role,
  intendedEmail,
  expiresHours,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/invitations`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        role,
        intendedEmail:
          typeof intendedEmail === 'string'
            ? intendedEmail.trim().toLowerCase()
            : '',
        expiresHours: Number(expiresHours),
      }),
      signal,
    }
  )

  if (
    !data ||
    typeof data.id !== 'string' ||
    typeof data.invitationCode !== 'string'
  ) {
    throw new ApiError(
      'Unable to create invitation right now.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

/**
 * Revoke an active hospital invitation (HOSPITAL_ADMIN only).
 */
export async function revokeHospitalInvitation({
  hospitalCode,
  invitationId,
  accessToken,
  signal,
}) {
  const encodedHospital = encodeURIComponent(hospitalCode)
  const encodedInvitation = encodeURIComponent(invitationId)
  const data = await requestJson(
    `/api/core/hospitals/${encodedHospital}/invitations/${encodedInvitation}/revoke`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }
  )

  if (!data || typeof data.id !== 'string') {
    throw new ApiError(
      'Unable to revoke invitation right now.',
      { status: 500, type: 'server' }
    )
  }

  return data
}

export function confirmBedCounts(accessToken, hospitalCode, beds) {
  return requestJson('/api/core/hospitals/' + encodeURIComponent(hospitalCode) + '/confirm-beds', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ versions: Object.fromEntries(beds.map(bed => [bed.id, bed.version])) }),
  })
}

export function fetchCityCapacity(accessToken, signal) {
  return requestJson('/api/core/city/capacity', {
    headers: { Authorization: `Bearer ${accessToken}` }, signal,
  })
}

export async function fetchPracticeCapacity(signal) {
  return (await fetchCityAvailability(signal)).hospitals
}

export function fetchPracticeTrips(accessToken, hospitalCode, signal) {
  const query = hospitalCode ? '?hospitalCode=' + encodeURIComponent(hospitalCode) : ''
  return requestJson('/api/core/practice/ambulance' + query, {
    headers: { Authorization: `Bearer ${accessToken}` }, signal, cache: 'no-store',
  })
}

export function changePracticeTrip(accessToken, body) {
  return requestJson('/api/core/practice/ambulance', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function updatePracticeDesks(accessToken, { hospitalCode, desks, previous }) {
  return requestJson('/api/core/city/capacity', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hospitalCode, desks, previous }),
  })
}
