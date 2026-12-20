import { ApiError, refreshAccessToken } from '../services/api.js'
import { expireSession, setTokens } from './authSlice.js'

const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.'

export class StaleSessionError extends Error {
  constructor() {
    super('Request belonged to an older session and was discarded.')
    this.name = 'StaleSessionError'
  }
}

// Module-level promise scoped to one sessionId so a new session never awaits
// or gets overwritten by a previous session's in-flight /auth/refresh request.
let inFlightRefreshPromise = null
let inFlightRefreshSessionId = null

function requestSharedTokenRefresh(refreshToken, sessionId, getState, dispatch) {
  if (
    !inFlightRefreshPromise ||
    inFlightRefreshSessionId !== sessionId
  ) {
    const thisRefreshSessionId = sessionId
    const promise = refreshAccessToken(refreshToken)
      .then((refreshed) => {
        if (getState().auth.sessionId !== thisRefreshSessionId) {
          throw new StaleSessionError()
        }
        dispatch(
          setTokens({
            accessToken: refreshed.access,
            refreshToken: refreshed.refresh,
            expectedSessionId: thisRefreshSessionId,
          })
        )
        return refreshed.access
      })
      .finally(() => {
        if (inFlightRefreshPromise === promise) {
          inFlightRefreshPromise = null
          inFlightRefreshSessionId = null
        }
      })

    inFlightRefreshPromise = promise
    inFlightRefreshSessionId = thisRefreshSessionId
  }

  return inFlightRefreshPromise
}

function assertSameSession(getState, requestSessionId) {
  if (getState().auth.sessionId !== requestSessionId) {
    throw new StaleSessionError()
  }
}

/**
 * Execute an authenticated API request with single-flight silent JWT refresh on 401.
 * Strictly isolated by auth.sessionId so delayed responses or refreshes from a
 * previous session can never overwrite or expire the current session.
 */
export async function executeWithAuthRefresh(
  { getState, dispatch },
  requestFn
) {
  const requestSessionId = getState().auth.sessionId
  const accessToken = getState().auth.accessToken
  if (!accessToken) {
    dispatch(
      expireSession({
        message: SESSION_EXPIRED_MESSAGE,
        expectedSessionId: requestSessionId,
      })
    )
    throw new ApiError(SESSION_EXPIRED_MESSAGE, {
      status: 401,
      type: 'credentials',
    })
  }

  try {
    const result = await requestFn(accessToken)
    assertSameSession(getState, requestSessionId)
    return result
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'StaleSessionError') {
      throw error
    }

    assertSameSession(getState, requestSessionId)

    if (!(error instanceof ApiError) || error.status !== 401) {
      throw error
    }

    const refreshToken = getState().auth.refreshToken
    if (!refreshToken) {
      dispatch(
        expireSession({
          message: SESSION_EXPIRED_MESSAGE,
          expectedSessionId: requestSessionId,
        })
      )
      throw error
    }

    let nextAccessToken
    try {
      nextAccessToken = await requestSharedTokenRefresh(
        refreshToken,
        requestSessionId,
        getState,
        dispatch
      )
    } catch (refreshError) {
      if (refreshError?.name === 'StaleSessionError') {
        throw refreshError
      }
      assertSameSession(getState, requestSessionId)
      dispatch(
        expireSession({
          message: SESSION_EXPIRED_MESSAGE,
          expectedSessionId: requestSessionId,
        })
      )
      throw new ApiError(SESSION_EXPIRED_MESSAGE, {
        status: 401,
        type: 'credentials',
      })
    }

    assertSameSession(getState, requestSessionId)

    try {
      const retryResult = await requestFn(nextAccessToken)
      assertSameSession(getState, requestSessionId)
      return retryResult
    } catch (retryError) {
      if (
        retryError?.name === 'AbortError' ||
        retryError?.name === 'StaleSessionError'
      ) {
        throw retryError
      }
      assertSameSession(getState, requestSessionId)
      if (retryError instanceof ApiError && retryError.status === 401) {
        dispatch(
          expireSession({
            message: SESSION_EXPIRED_MESSAGE,
            expectedSessionId: requestSessionId,
          })
        )
      }
      throw retryError
    }
  }
}
