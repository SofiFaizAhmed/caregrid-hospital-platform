import {
  TRACKING_CODE_FORMAT_ERROR,
  validateTrackingCode,
} from '../utils/tokenTrackerRules.js'

const RAW_API_BASE_URL =
  import.meta.env?.VITE_API_BASE_URL || 'http://localhost:8000'

const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, '')

/**
 * Structured error for public OPD token lookups so UI states distinguish
 * 404, 429, network failures, and server errors without guessing from strings.
 */
export class TokenApiError extends Error {
  constructor(code, message, status = null) {
    super(message)
    this.name = 'TokenApiError'
    this.code = code
    this.status = status
  }
}

/**
 * Fetch live city-wide hospital bed availability from hospital-core-service.
 * Accepts an AbortSignal so callers can cancel in-flight requests cleanly.
 */
export async function fetchCityAvailability(signal) {
  const url = `${API_BASE_URL}/api/core/public/city-availability`

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    signal,
  })

  if (!response.ok) {
    throw new Error(
      `CareGrid Core API returned HTTP ${response.status} (${response.statusText || 'request failed'}).`
    )
  }

  const data = await response.json()

  if (
    !data ||
    typeof data !== 'object' ||
    (data.updatedAt !== null && typeof data.updatedAt !== 'string') ||
    !Array.isArray(data.hospitals)
  ) {
    throw new Error(
      'CareGrid Core API returned an unexpected response format.'
    )
  }

  return data
}

/**
 * Fetch live zero-PII OPD token status by tracking code via POST body
 * (keeps private codes out of URL paths and query strings).
 * Preserves AbortError cleanly for request cancellation.
 */
export async function fetchPublicTokenStatus(trackingCode, signal) {
  const check = validateTrackingCode(trackingCode)
  if (!check.valid) {
    throw new TokenApiError(
      'invalid_format',
      check.error || TRACKING_CODE_FORMAT_ERROR,
      400
    )
  }
  const normalizedCode = check.normalizedCode
  const url = `${API_BASE_URL}/api/core/public/tokens/lookup`

  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ trackingCode: normalizedCode }),
      signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }

    throw new TokenApiError(
      'network',
      'Live token lookup is currently unavailable. Please check with the hospital reception desk.'
    )
  }

  if (!response.ok) {
    if (response.status === 400) {
      throw new TokenApiError(
        'invalid_format',
        'Use the private code on your receipt, formatted CG-XXXX-XXXX.',
        400
      )
    }

    if (response.status === 404) {
      throw new TokenApiError(
        'not_found',
        'Tracking code not found. Please check your receipt or ask the reception desk.',
        404
      )
    }

    if (response.status === 429) {
      throw new TokenApiError(
        'rate_limited',
        'Too many lookup requests. Please wait a moment and try again.',
        429
      )
    }

    throw new TokenApiError(
      'server',
      'Live token lookup is currently unavailable. Please check with the hospital reception desk.',
      response.status
    )
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new TokenApiError(
      'server',
      'Live token lookup is currently unavailable. Please check with the hospital reception desk.',
      response.status
    )
  }

  if (
    !data ||
    typeof data !== 'object' ||
    typeof data.trackingCode !== 'string' ||
    typeof data.displayNumber !== 'string' ||
    typeof data.status !== 'string'
  ) {
    throw new TokenApiError(
      'server',
      'Live token lookup is currently unavailable. Please check with the hospital reception desk.',
      response.status
    )
  }

  return data
}
