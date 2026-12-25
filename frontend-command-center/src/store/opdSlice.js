import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import {
  ApiError,
  callNextOpdToken,
  fetchHospitalOpdQueues,
  fetchQueueTokens,
  issueOpdToken,
  updateOpdToken,
} from '../services/api.js'
import { executeWithAuthRefresh } from './authRefresh.js'
import {
  expireSession,
  lockSession,
  loginAndLoadProfile,
  logout,
} from './authSlice.js'

const initialState = {
  hospitalCode: null,
  serviceDate: null,
  queues: [],
  selectedQueueId: null,
  tokens: [],
  queuesStatus: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  tokensStatus: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  queuesError: null,
  tokensError: null,
  isStale: false,
  isQuietRefreshingQueues: false,
  isQuietRefreshingTokens: false,
  activeQueuesRequestId: null,
  activeTokensRequestId: null,
  activeTokensQueueId: null,
  tokensMutationEpoch: 0,
  tokensFetchStartEpoch: 0,
  isIssuing: false,
  isCallingNext: false,
  updatingTokenId: null,
  lastIssuedReceipt: null,
  actionFeedback: null, // { type: 'success' | 'conflict' | 'error', message }
  lastCheckedAt: null,
  lastServerUpdatedAt: null,
  lastUpdated: null,
}

function isStaleSessionError(error, getState, requestSessionId) {
  return (
    error?.name === 'StaleSessionError' ||
    getState().auth.sessionId !== requestSessionId
  )
}

function resyncQueueState(dispatch, getState, queueId, requestSessionId) {
  const state = getState()
  if (state.auth.sessionId !== requestSessionId) {
    return
  }
  dispatch({ type: 'opd/markOpdMutated' })
  const hospitalCode = state.opd.hospitalCode || state.auth.user?.hospitalCode
  if (hospitalCode) {
    dispatch(loadHospitalOpdQueues(hospitalCode))
  }
  if (queueId && getState().opd.selectedQueueId === queueId) {
    dispatch(loadQueueTokens(queueId))
  }
}

function unpackHospitalCodeArg(arg) {
  if (arg && typeof arg === 'object') {
    return {
      hospitalCode: arg.hospitalCode,
      quiet: Boolean(arg.quiet),
    }
  }
  return {
    hospitalCode: arg,
    quiet: false,
  }
}

function unpackQueueIdArg(arg) {
  if (arg && typeof arg === 'object') {
    return {
      queueId: arg.queueId,
      quiet: Boolean(arg.quiet),
    }
  }
  return {
    queueId: arg,
    quiet: false,
  }
}

export const loadHospitalOpdQueues = createAsyncThunk(
  'opd/loadHospitalOpdQueues',
  async (
    arg,
    { getState, dispatch, requestId, signal, rejectWithValue }
  ) => {
    const { hospitalCode } = unpackHospitalCodeArg(arg)
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => fetchHospitalOpdQueues(hospitalCode, token, signal)
      )
      const latest = getState()
      if (latest.auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      if (latest.opd.activeQueuesRequestId !== requestId) {
        return rejectWithValue({ staleOpdRead: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (getState().opd.activeQueuesRequestId !== requestId) {
        return rejectWithValue({ staleOpdRead: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue(error.message)
      }
      return rejectWithValue('Unable to load OPD queues right now.')
    }
  }
)

export const loadQueueTokens = createAsyncThunk(
  'opd/loadQueueTokens',
  async (
    arg,
    { getState, dispatch, requestId, signal, rejectWithValue }
  ) => {
    const { queueId } = unpackQueueIdArg(arg)
    const requestSessionId = getState().auth.sessionId
    const startedMutationEpoch = getState().opd.tokensMutationEpoch
    const isStaleRead = () => {
      const latest = getState()
      return (
        latest.opd.selectedQueueId !== queueId ||
        latest.opd.activeTokensRequestId !== requestId ||
        latest.opd.tokensMutationEpoch !== startedMutationEpoch
      )
    }
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => fetchQueueTokens(queueId, token, signal)
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      if (isStaleRead()) {
        return rejectWithValue({ staleOpdRead: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (isStaleRead()) {
        return rejectWithValue({ staleOpdRead: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue(error.message)
      }
      return rejectWithValue('Unable to load queue tokens right now.')
    }
  }
)

export const issueTokenThunk = createAsyncThunk(
  'opd/issueToken',
  async (
    { queueId, patientReference, priority },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const issued = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          issueOpdToken({
            queueId,
            patientReference,
            priority,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      resyncQueueState(dispatch, getState, queueId, requestSessionId)
      return { token: issued, queueId }
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        if (error.status === 409) {
          resyncQueueState(dispatch, getState, queueId, requestSessionId)
        }
        return rejectWithValue({
          status: error.status,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        message: 'Unable to issue an OPD token right now.',
      })
    }
  }
)

export const callNextTokenThunk = createAsyncThunk(
  'opd/callNextToken',
  async (queueId, { getState, dispatch, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const called = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => callNextOpdToken(queueId, token)
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      resyncQueueState(dispatch, getState, queueId, requestSessionId)
      return called
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        if (error.status === 409) {
          resyncQueueState(dispatch, getState, queueId, requestSessionId)
        }
        return rejectWithValue({
          status: error.status,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        message: 'Unable to call the next patient right now.',
      })
    }
  }
)

export const updateTokenThunk = createAsyncThunk(
  'opd/updateToken',
  async (
    { tokenId, status, priority, queueId },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    const activeQueueId = queueId || getState().opd.selectedQueueId
    try {
      const updated = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          updateOpdToken({
            tokenId,
            status,
            priority,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      resyncQueueState(dispatch, getState, activeQueueId, requestSessionId)
      return updated
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        if (error.status === 409) {
          resyncQueueState(dispatch, getState, activeQueueId, requestSessionId)
        }
        return rejectWithValue({
          status: error.status,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        message: 'Unable to update this token right now.',
      })
    }
  }
)

function shouldIgnoreRejected(action) {
  return Boolean(
    action.meta.aborted ||
      action.payload?.staleSession ||
      action.payload?.staleOpdRead
  )
}

const opdSlice = createSlice({
  name: 'opd',
  initialState,
  reducers: {
    selectQueue(state, action) {
      if (state.selectedQueueId !== action.payload) {
        state.selectedQueueId = action.payload
        state.tokens = []
        state.tokensStatus = 'idle'
        state.tokensError = null
        state.isQuietRefreshingTokens = false
        state.isStale = false
        state.activeTokensRequestId = null
        state.activeTokensQueueId = action.payload
        state.tokensMutationEpoch += 1
        state.actionFeedback = null
        state.lastIssuedReceipt = null
      }
    },
    markOpdMutated(state) {
      state.tokensMutationEpoch += 1
      state.activeTokensRequestId = null
      state.isQuietRefreshingTokens = false
      if (state.tokensStatus === 'loading') {
        state.tokensStatus = state.tokens.length > 0 ? 'succeeded' : 'idle'
      }
    },
    clearOpdFeedback(state) {
      state.actionFeedback = null
    },
    clearIssuedReceipt(state) {
      state.lastIssuedReceipt = null
    },
  },
  extraReducers: (builder) => {
    builder
      // Multi-tenant hygiene: clear all OPD queue records on every session transition.
      .addCase(loginAndLoadProfile.fulfilled, () => initialState)
      .addCase(logout, () => initialState)
      .addCase(expireSession, () => initialState)
      .addCase(lockSession, () => initialState)

      .addCase(loadHospitalOpdQueues.pending, (state, action) => {
        const { quiet } = unpackHospitalCodeArg(action.meta.arg)
        state.activeQueuesRequestId = action.meta.requestId
        if (quiet && state.queues.length > 0) {
          state.isQuietRefreshingQueues = true
        } else {
          state.queuesStatus = 'loading'
          state.queuesError = null
        }
      })
      .addCase(loadHospitalOpdQueues.fulfilled, (state, action) => {
        if (action.meta.requestId !== state.activeQueuesRequestId) {
          return
        }
        state.activeQueuesRequestId = null
        state.isQuietRefreshingQueues = false
        state.queuesStatus = 'succeeded'
        state.hospitalCode = action.payload.hospitalCode
        state.serviceDate = action.payload.serviceDate
        state.queues = action.payload.queues
        state.queuesError = null
        if (state.tokensStatus !== 'failed') {
          state.isStale = false
        }
        state.lastCheckedAt = new Date().toISOString()
        if (action.payload?.updatedAt ?? action.payload?.lastUpdated) {
          state.lastServerUpdatedAt =
            action.payload.updatedAt ?? action.payload.lastUpdated
          state.lastUpdated = state.lastServerUpdatedAt
        }

        const stillExists = state.queues.some(
          (queue) => queue.id === state.selectedQueueId
        )
        if (!stillExists) {
          state.selectedQueueId = state.queues[0]?.id ?? null
          state.activeTokensRequestId = null
          state.activeTokensQueueId = state.selectedQueueId
          state.isQuietRefreshingTokens = false
          if (state.tokensStatus === 'loading') {
            state.tokensStatus = 'idle'
          }
          state.tokens = []
          state.lastIssuedReceipt = null
        }
      })
      .addCase(loadHospitalOpdQueues.rejected, (state, action) => {
        if (
          shouldIgnoreRejected(action) ||
          action.meta.requestId !== state.activeQueuesRequestId
        ) {
          return
        }
        state.activeQueuesRequestId = null
        state.isQuietRefreshingQueues = false
        state.queuesStatus = 'failed'
        state.queuesError = action.payload || 'Unable to load OPD queues.'
        if (state.queues.length > 0) {
          state.isStale = true
        }
      })

      .addCase(loadQueueTokens.pending, (state, action) => {
        const { queueId, quiet } = unpackQueueIdArg(action.meta.arg)
        if (queueId !== state.selectedQueueId) {
          return
        }
        state.activeTokensRequestId = action.meta.requestId
        state.activeTokensQueueId = queueId
        state.tokensFetchStartEpoch = state.tokensMutationEpoch
        if (quiet && state.tokensStatus === 'succeeded') {
          state.isQuietRefreshingTokens = true
        } else {
          state.tokensStatus = 'loading'
          state.tokensError = null
        }
      })
      .addCase(loadQueueTokens.fulfilled, (state, action) => {
        const { queueId } = unpackQueueIdArg(action.meta.arg)
        if (
          action.meta.requestId !== state.activeTokensRequestId ||
          queueId !== state.selectedQueueId ||
          state.tokensFetchStartEpoch !== state.tokensMutationEpoch
        ) {
          return
        }
        state.activeTokensRequestId = null
        state.isQuietRefreshingTokens = false
        state.tokensStatus = 'succeeded'
        state.tokens = action.payload.tokens
        state.tokensError = null
        if (state.queuesStatus !== 'failed') {
          state.isStale = false
        }
        state.lastCheckedAt = new Date().toISOString()
        state.lastServerUpdatedAt =
          action.payload?.updatedAt ?? action.payload?.lastUpdated ?? null
        state.lastUpdated = state.lastServerUpdatedAt
      })
      .addCase(loadQueueTokens.rejected, (state, action) => {
        const { queueId } = unpackQueueIdArg(action.meta.arg)
        if (
          shouldIgnoreRejected(action) ||
          action.meta.requestId !== state.activeTokensRequestId ||
          queueId !== state.selectedQueueId ||
          state.tokensFetchStartEpoch !== state.tokensMutationEpoch
        ) {
          return
        }
        state.activeTokensRequestId = null
        state.isQuietRefreshingTokens = false
        state.tokensStatus = 'failed'
        state.tokensError = action.payload || 'Unable to load queue tokens.'
        if (state.tokens.length > 0 || state.queues.length > 0) {
          state.isStale = true
        }
      })

      .addCase(issueTokenThunk.pending, (state) => {
        state.isIssuing = true
        state.actionFeedback = null
      })
      .addCase(issueTokenThunk.fulfilled, (state, action) => {
        const { token, queueId } = action.payload
        state.isIssuing = false
        // Ignore late completion if user already switched to another department.
        if (queueId !== state.selectedQueueId) {
          return
        }
        const queue = state.queues.find((item) => item.id === queueId)
        state.lastIssuedReceipt = {
          displayNumber: token.displayNumber,
          trackingCode: token.trackingCode,
          patientReference: token.patientReference || '',
          priority: token.priority,
          queueName: queue?.name || 'OPD Queue',
        }
        state.actionFeedback = {
          type: 'success',
          message: `Issued token ${token.displayNumber} (${token.priority}).`,
        }
      })
      .addCase(issueTokenThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.isIssuing = false
        if (action.meta.arg?.queueId !== state.selectedQueueId) {
          return
        }
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? `${detail || 'Queue state changed.'} Refreshed with latest server data.`
              : detail || 'Unable to issue token.',
        }
      })

      .addCase(callNextTokenThunk.pending, (state) => {
        state.isCallingNext = true
        state.actionFeedback = null
      })
      .addCase(callNextTokenThunk.fulfilled, (state, action) => {
        const called = action.payload
        state.isCallingNext = false
        if (action.meta.arg !== state.selectedQueueId) {
          return
        }
        state.actionFeedback = {
          type: 'success',
          message: `Called next patient: ${called.displayNumber} (${called.priority}).`,
        }
      })
      .addCase(callNextTokenThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.isCallingNext = false
        if (action.meta.arg !== state.selectedQueueId) {
          return
        }
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? `${detail || 'No waiting tokens available.'} Refreshed with latest server data.`
              : detail || 'Unable to call the next patient.',
        }
      })

      .addCase(updateTokenThunk.pending, (state, action) => {
        state.updatingTokenId = action.meta.arg.tokenId
        state.actionFeedback = null
      })
      .addCase(updateTokenThunk.fulfilled, (state, action) => {
        const updated = action.payload
        state.updatingTokenId = null
        if (
          action.meta.arg?.queueId &&
          action.meta.arg.queueId !== state.selectedQueueId
        ) {
          return
        }
        state.actionFeedback = {
          type: 'success',
          message: `Updated ${updated.displayNumber}: ${updated.status.replaceAll('_', ' ')} (${updated.priority}).`,
        }
      })
      .addCase(updateTokenThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.updatingTokenId = null
        if (
          action.meta.arg?.queueId &&
          action.meta.arg.queueId !== state.selectedQueueId
        ) {
          return
        }
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? `${detail || 'Token was updated by another staff member.'} Refreshed with latest server data.`
              : detail || 'Unable to update token.',
        }
      })
  },
})

export const {
  selectQueue,
  markOpdMutated,
  clearOpdFeedback,
  clearIssuedReceipt,
} = opdSlice.actions
export default opdSlice.reducer
