import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { ApiError, fetchCurrentStaff, loginStaff } from '../services/api.js'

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
}

export const loginAndLoadProfile = createAsyncThunk(
  'auth/loginAndLoadProfile',
  async ({ username, password }, { rejectWithValue }) => {
    try {
      const tokens = await loginStaff(username.trim(), password)
      const profile = await fetchCurrentStaff(tokens.access)

      return {
        accessToken: tokens.access,
        refreshToken: tokens.refresh,
        user: profile,
      }
    } catch (error) {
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
    },
    clearAuthError(state) {
      state.error = null
      state.errorType = null
      if (state.status === 'error') {
        state.status = 'idle'
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loginAndLoadProfile.pending, (state) => {
        state.status = 'loading'
        state.error = null
        state.errorType = null
      })
      .addCase(loginAndLoadProfile.fulfilled, (state, action) => {
        state.status = 'authenticated'
        state.accessToken = action.payload.accessToken
        state.refreshToken = action.payload.refreshToken
        state.user = action.payload.user
        state.error = null
        state.errorType = null
        state.sessionId += 1
      })
      .addCase(loginAndLoadProfile.rejected, (state, action) => {
        state.status = 'error'
        state.accessToken = null
        state.refreshToken = null
        state.user = null
        state.error =
          action.payload?.message || 'Unable to sign in. Please try again.'
        state.errorType = action.payload?.type || 'server'
      })
  },
})

export const {
  logout,
  setTokens,
  expireSession,
  lockSession,
  clearAuthError,
} = authSlice.actions
export default authSlice.reducer
