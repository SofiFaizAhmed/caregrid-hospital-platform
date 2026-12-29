import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { ApiError, fetchCurrentStaff, loginPracticeAccount, loginStaff } from '../services/api.js'

const initialState = {
  // Tokens live strictly in Redux memory (never persisted in browser storage).
  accessToken: null,
  refreshToken: null,
  user: null,
  status: 'idle',
  error: null,
  errorType: null,
  // Monotonic epoch incremented on every auth boundary so stale async work is ignored.
  sessionId: 0,
  // Tracks the sole active loginAndLoadProfile requestId; stale logins are discarded.
  activeLoginRequestId: null,
}

export const loginAndLoadProfile = createAsyncThunk(
  'auth/loginAndLoadProfile',
  async ({ username, password, practiceUsername }, { getState, requestId, rejectWithValue }) => {
    try {
      const tokens = practiceUsername
        ? await loginPracticeAccount(practiceUsername)
        : await loginStaff(username.trim(), password)
      if (getState().auth.activeLoginRequestId !== requestId) {
        return rejectWithValue({ staleLogin: true })
      }

      const profile = await fetchCurrentStaff(tokens.access)
      // Re-check before returning so a stale fulfilled action is never dispatched
      // (preventing bedsSlice/opdSlice from wiping a newer authenticated session).
      if (getState().auth.activeLoginRequestId !== requestId) {
        return rejectWithValue({ staleLogin: true })
      }

      return {
        accessToken: tokens.access,
        refreshToken: tokens.refresh,
        user: profile,
      }
    } catch (error) {
      if (getState().auth.activeLoginRequestId !== requestId) {
        return rejectWithValue({ staleLogin: true })
      }

      if (error instanceof ApiError) {
        return rejectWithValue({
          message: error.message,
          type: error.type,
        })
      }

      return rejectWithValue({
        message: 'An unexpected error occurred while signing in.',
        type: 'server',
      })
    }
  }
)

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    logout(state) {
      const nextSessionId = state.sessionId + 1
      return {
        ...initialState,
        sessionId: nextSessionId,
        activeLoginRequestId: null,
      }
    },
    setTokens(state, action) {
      if (
        action.payload?.expectedSessionId !== undefined &&
        action.payload.expectedSessionId !== state.sessionId
      ) {
        return
      }
      if (action.payload?.accessToken) {
        state.accessToken = action.payload.accessToken
      }
      if (action.payload?.refreshToken) {
        state.refreshToken = action.payload.refreshToken
      }
    },
    expireSession(state, action) {
      const payload =
        typeof action.payload === 'string'
          ? { message: action.payload }
          : action.payload || {}
      if (
        payload.expectedSessionId !== undefined &&
        payload.expectedSessionId !== state.sessionId
      ) {
        return
      }
      state.accessToken = null
      state.refreshToken = null
      state.user = null
      state.status = 'error'
      state.error =
        payload.message || 'Your session expired. Please sign in again.'
      state.errorType = 'expired'
      state.sessionId += 1
      state.activeLoginRequestId = null
    },
    lockSession(state, action) {
      state.accessToken = null
      state.refreshToken = null
      state.user = null
      state.status = 'error'
      state.error =
        action.payload ||
        'Workstation locked due to inactivity. Please sign in to continue.'
      state.errorType = 'locked'
      state.sessionId += 1
      state.activeLoginRequestId = null
    },
    clearAuthError(state) {
      state.error = null
      state.errorType = null
      if (state.status === 'error') {
        state.status = 'idle'
      }
    },
    cancelPendingLogin(state) {
      state.activeLoginRequestId = null
      if (state.status === 'loading' || state.status === 'error') {
        state.status = 'idle'
      }
      state.error = null
      state.errorType = null
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loginAndLoadProfile.pending, (state, action) => {
        state.status = 'loading'
        state.error = null
        state.errorType = null
        state.activeLoginRequestId = action.meta.requestId
      })
      .addCase(loginAndLoadProfile.fulfilled, (state, action) => {
        if (
          !action.meta?.requestId ||
          state.activeLoginRequestId !== action.meta.requestId
        ) {
          return
        }
        state.status = 'authenticated'
        state.accessToken = action.payload.accessToken
        state.refreshToken = action.payload.refreshToken
        state.user = action.payload.user
        state.error = null
        state.errorType = null
        state.sessionId += 1
        state.activeLoginRequestId = null
      })
      .addCase(loginAndLoadProfile.rejected, (state, action) => {
        if (
          action.payload?.staleLogin ||
          !action.meta?.requestId ||
          state.activeLoginRequestId !== action.meta.requestId
        ) {
          return
        }
        state.status = 'error'
        state.accessToken = null
        state.refreshToken = null
        state.user = null
        state.error =
          action.payload?.message || 'Unable to sign in. Please try again.'
        state.errorType = action.payload?.type || 'server'
        state.activeLoginRequestId = null
      })
  },
})

export const {
  logout,
  setTokens,
  expireSession,
  lockSession,
  clearAuthError,
  cancelPendingLogin,
} = authSlice.actions
export default authSlice.reducer
