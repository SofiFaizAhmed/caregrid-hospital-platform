import { ApiError, refreshAccessToken } from '../services/api.js'
import { expireSession, setTokens } from './authSlice.js'

const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.'

// Module-level promise ensures concurrent 401 responses share one /auth/refresh call.
let inFlightRefreshPromise = null

function requestSharedTokenRefresh(refreshToken, dispatch) {
  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = refreshAccessToken(refreshToken)
      .then((refreshed) => {
        dispatch(
          setTokens({
            accessToken: refreshed.access,
            refreshToken: refreshed.refresh,
          })
        )
        return refreshed.access
      })
      .finally(() => {
        inFlightRefreshPromise = null
      })
  }

  return inFlightRefreshPromise
}

/**
 * Execute an authenticated API request with single-flight silent JWT refresh on 401.
 * Retries the request at most once with the refreshed access token.
 * AbortError is always rethrown untouched and never treated as an auth failure.
 */
export async function executeWithAuthRefresh(
  { getState, dispatch },
  requestFn
) {
  const accessToken = getState().auth.accessToken
  if (!accessToken) {
    dispatch(expireSession(SESSION_EXPIRED_MESSAGE))
    throw new ApiError(SESSION_EXPIRED_MESSAGE, {
      status: 401,
      type: 'credentials',
    })
  }

  try {
    return await requestFn(accessToken)
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }

    if (!(error instanceof ApiError) || error.status !== 401) {
      throw error
    }

    const refreshToken = getState().auth.refreshToken
    if (!refreshToken) {
      dispatch(expireSession(SESSION_EXPIRED_MESSAGE))
      throw error
    }

    let nextAccessToken
    try {
      nextAccessToken = await requestSharedTokenRefresh(refreshToken, dispatch)
    } catch {
      dispatch(expireSession(SESSION_EXPIRED_MESSAGE))
      throw new ApiError(SESSION_EXPIRED_MESSAGE, {
        status: 401,
        type: 'credentials',
      })
    }

    try {
      return await requestFn(nextAccessToken)
    } catch (retryError) {
      if (retryError?.name === 'AbortError') {
        throw retryError
      }
      if (retryError instanceof ApiError && retryError.status === 401) {
        dispatch(expireSession(SESSION_EXPIRED_MESSAGE))
      }
      throw retryError
    }
  }
}
