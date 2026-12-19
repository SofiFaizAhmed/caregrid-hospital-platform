const RAW_API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'

const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, '')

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
    typeof data.updatedAt !== 'string' ||
    !Array.isArray(data.hospitals)
  ) {
    throw new Error(
      'CareGrid Core API returned an unexpected response format.'
    )
  }

  return data
}
