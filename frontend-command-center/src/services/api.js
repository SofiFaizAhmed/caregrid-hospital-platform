const RAW_API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'

export const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, '')

export class ApiError extends Error {
  constructor(message, { status = 0, type = 'server' } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.type = type
  }
}

async function parseJsonSafely(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function requestJson(path, options = {}) {
  const url = `${API_BASE_URL}${path}`
  let response

  try {
    response = await fetch(url, options)
  } catch {
    throw new ApiError(
      `Unable to reach the CareGrid Core API at ${API_BASE_URL}. Confirm the backend server is running and try again.`,
      { status: 0, type: 'network' }
    )
  }

  const data = await parseJsonSafely(response)

  if (!response.ok) {
    const detail =
      data && typeof data.detail === 'string' ? data.detail : null

    if (response.status === 401) {
      throw new ApiError(
        detail || 'Invalid username or password. Please verify your credentials.',
        { status: 401, type: 'credentials' }
      )
    }

    throw new ApiError(
      detail ||
        `CareGrid Core API returned HTTP ${response.status} (${response.statusText || 'request failed'}).`,
      { status: response.status, type: 'server' }
    )
  }

  return data
}

/**
 * Authenticate staff credentials via SimpleJWT token obtain endpoint.
 * Returns { access, refresh }.
 */
export async function loginStaff(username, password) {
  const data = await requestJson('/api/core/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ username, password }),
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
 * Fetch the authenticated staff member's server-verified profile.
 * Returns { username, role, hospitalCode }.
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
  }
}
