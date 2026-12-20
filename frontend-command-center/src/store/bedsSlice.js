import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import {
  ApiError,
  admitPatient,
  dischargeBed,
  fetchCityAvailability,
  fetchHospitalBeds,
  holdHospitalBed,
  markBedReady,
  releaseBedHold,
  updateHospitalPublicVisibility,
} from '../services/api.js'
import { executeWithAuthRefresh } from './authRefresh.js'
import {
  expireSession,
  lockSession,
  loginAndLoadProfile,
  logout,
} from './authSlice.js'

const initialState = {
  hospitalData: null, // { hospitalCode, beds: [...] }
  cityData: null, // { updatedAt, hospitals: [...] }
  status: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  error: null,
  lastUpdated: null,
  holdingBedId: null,
  admittingBedId: null,
  releasingBedId: null,
  dischargingBedId: null,
  markingReadyBedId: null,
  isUpdatingVisibility: false,
  actionFeedback: null, // { type: 'success' | 'conflict' | 'error', message: string } | null
}

function isStaleSessionError(error, getState, requestSessionId) {
  return (
    error?.name === 'StaleSessionError' ||
    getState().auth.sessionId !== requestSessionId
  )
}

function resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId) {
  if (error.status !== 409) {
    return
  }
  const state = getState()
  if (state.auth.sessionId !== requestSessionId) {
    return
  }
  const hospitalCode =
    state.beds.hospitalData?.hospitalCode || state.auth.user?.hospitalCode
  if (hospitalCode) {
    dispatch(loadHospitalBeds(hospitalCode))
  }
}

export const loadHospitalBeds = createAsyncThunk(
  'beds/loadHospitalBeds',
  async (hospitalCode, { getState, dispatch, signal, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => fetchHospitalBeds(hospitalCode, token, signal)
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue(error.message)
      }
      return rejectWithValue('Unable to load hospital beds right now.')
    }
  }
)

export const loadCityOverview = createAsyncThunk(
  'beds/loadCityOverview',
  async (_, { getState, signal, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await fetchCityAvailability(signal)
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue(error.message)
      }
      return rejectWithValue('Unable to load citywide availability right now.')
    }
  }
)

export const holdBed = createAsyncThunk(
  'beds/holdBed',
  async (bedId, { getState, dispatch, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => holdHospitalBed(bedId, token)
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId)
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }

      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to place a hold on this bed right now.',
      })
    }
  }
)

export const admitPatientThunk = createAsyncThunk(
  'beds/admitPatient',
  async (
    { bedId, patientReference, idempotencyKey },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    try {
      // Retry on 401 closes over the exact same idempotencyKey for safe deduplication.
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          admitPatient({
            bedId,
            patientReference,
            idempotencyKey,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId)
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }

      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to complete patient admission right now.',
      })
    }
  }
)

export const releaseBedHoldThunk = createAsyncThunk(
  'beds/releaseBedHold',
  async (bedId, { getState, dispatch, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => releaseBedHold(bedId, token)
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId)
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to release this bed hold right now.',
      })
    }
  }
)

export const dischargeBedThunk = createAsyncThunk(
  'beds/dischargeBed',
  async (
    {
      bedId,
      expectedBedVersion,
      admissionId = null,
      noActiveAdmissionConfirmed = false,
    },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          dischargeBed({
            bedId,
            expectedBedVersion,
            admissionId,
            noActiveAdmissionConfirmed,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId)
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to discharge this bed right now.',
      })
    }
  }
)

export const markBedReadyThunk = createAsyncThunk(
  'beds/markBedReady',
  async (
    { bedId, cleaningConfirmed, staffAndEquipmentReady },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          markBedReady({
            bedId,
            cleaningConfirmed,
            staffAndEquipmentReady,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        resyncHospitalBedsOnConflict(error, getState, dispatch, requestSessionId)
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to mark this bed ready right now.',
      })
    }
  }
)

export const togglePublicVisibilityThunk = createAsyncThunk(
  'beds/togglePublicVisibility',
  async (
    { hospitalCode, paused, reason = '' },
    { getState, dispatch, rejectWithValue }
  ) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) =>
          updateHospitalPublicVisibility({
            hospitalCode,
            paused,
            reason,
            accessToken: token,
          })
      )
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue({
          status: error.status,
          type: error.type,
          message: error.message,
        })
      }
      return rejectWithValue({
        status: 0,
        type: 'network',
        message: 'Unable to update public portal visibility right now.',
      })
    }
  }
)

function shouldIgnoreRejected(action) {
  return Boolean(action.meta.aborted || action.payload?.staleSession)
}

const bedsSlice = createSlice({
  name: 'beds',
  initialState,
  reducers: {
    clearActionFeedback(state) {
      state.actionFeedback = null
    },
  },
  extraReducers: (builder) => {
    builder
      // Multi-tenant hygiene: wipe all bed/city records on every session transition.
      .addCase(loginAndLoadProfile.fulfilled, () => initialState)
      .addCase(logout, () => initialState)
      .addCase(expireSession, () => initialState)
      .addCase(lockSession, () => initialState)

      .addCase(loadHospitalBeds.pending, (state) => {
        state.status = 'loading'
        state.error = null
      })
      .addCase(loadHospitalBeds.fulfilled, (state, action) => {
        state.status = 'succeeded'
        state.hospitalData = action.payload
        state.cityData = null
        state.error = null
        state.lastUpdated = new Date().toISOString()
      })
      .addCase(loadHospitalBeds.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.status = 'failed'
        state.error = action.payload || 'Unable to load hospital beds.'
      })

      .addCase(loadCityOverview.pending, (state) => {
        state.status = 'loading'
        state.error = null
      })
      .addCase(loadCityOverview.fulfilled, (state, action) => {
        state.status = 'succeeded'
        state.cityData = action.payload
        state.hospitalData = null
        state.error = null
        state.lastUpdated = action.payload.updatedAt
      })
      .addCase(loadCityOverview.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.status = 'failed'
        state.error = action.payload || 'Unable to load citywide availability.'
      })

      .addCase(holdBed.pending, (state, action) => {
        state.holdingBedId = action.meta.arg
        state.actionFeedback = null
      })
      .addCase(holdBed.fulfilled, (state, action) => {
        const updated = action.payload
        state.holdingBedId = null

        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = updated.holdExpiresAt
            match.version = updated.version
            match.heldBy = updated.heldBy
          }
        }

        state.lastUpdated = new Date().toISOString()
        state.actionFeedback = {
          type: 'success',
          message: `Bed ${updated.bedNumber} held for 15 minutes (v${updated.version}).`,
        }
      })
      .addCase(holdBed.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.holdingBedId = null
        const status = action.payload?.status
        const detail = action.payload?.message

        if (status === 409) {
          state.actionFeedback = {
            type: 'conflict',
            message: `${detail || 'Another clinician already locked or occupied this bed.'} Grid refreshed with latest PostgreSQL state.`,
          }
        } else {
          state.actionFeedback = {
            type: 'error',
            message: detail || 'Unable to place a hold on this bed.',
          }
        }
      })

      .addCase(admitPatientThunk.pending, (state, action) => {
        state.admittingBedId = action.meta.arg.bedId
        state.actionFeedback = null
      })
      .addCase(admitPatientThunk.fulfilled, (state, action) => {
        const admission = action.payload
        state.admittingBedId = null

        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === admission.bedId
          )
          if (match) {
            match.status = 'OCCUPIED'
            match.holdExpiresAt = null
            match.heldBy = null
            match.activeAdmissionId = admission.id
            if (typeof admission.bedVersion === 'number') {
              match.version = admission.bedVersion
            }
          }
        }

        state.lastUpdated = new Date().toISOString()
        const replayTag = admission.replayed
          ? ' (idempotent replay — HTTP 200, no duplicate created)'
          : ''
        state.actionFeedback = {
          type: 'success',
          message: `Admitted ${admission.patientReference} to bed ${admission.bedNumber} (v${admission.bedVersion})${replayTag}.`,
        }
      })
      .addCase(admitPatientThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.admittingBedId = null
        const status = action.payload?.status
        const detail = action.payload?.message

        if (status === 409) {
          state.actionFeedback = {
            type: 'conflict',
            message: `${detail || 'This bed was just updated by another clinician.'} Grid refreshed with latest PostgreSQL state.`,
          }
        } else {
          state.actionFeedback = {
            type: 'error',
            message: detail || 'Unable to complete patient admission.',
          }
        }
      })

      .addCase(releaseBedHoldThunk.pending, (state, action) => {
        state.releasingBedId = action.meta.arg
        state.actionFeedback = null
      })
      .addCase(releaseBedHoldThunk.fulfilled, (state, action) => {
        const updated = action.payload
        state.releasingBedId = null
        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = null
            match.heldBy = null
            match.version = updated.version
          }
        }
        state.lastUpdated = new Date().toISOString()
        state.actionFeedback = {
          type: 'success',
          message: `Released hold on bed ${updated.bedNumber}; now AVAILABLE (v${updated.version}).`,
        }
      })
      .addCase(releaseBedHoldThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.releasingBedId = null
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? `${detail || 'Bed state changed before hold release.'} Grid refreshed with latest PostgreSQL state.`
              : detail || 'Unable to release this bed hold.',
        }
      })

      .addCase(dischargeBedThunk.pending, (state, action) => {
        state.dischargingBedId = action.meta.arg.bedId
        state.actionFeedback = null
      })
      .addCase(dischargeBedThunk.fulfilled, (state, action) => {
        const updated = action.payload
        state.dischargingBedId = null
        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = null
            match.heldBy = null
            match.activeAdmissionId = null
            match.version = updated.version
          }
        }
        const closedCount = Array.isArray(updated.dischargedAdmissionIds)
          ? updated.dischargedAdmissionIds.length
          : 0
        const admissionSuffix =
          closedCount > 0
            ? ` (${closedCount} admission record${closedCount === 1 ? '' : 's'} closed)`
            : ' (no open admission record)'
        state.lastUpdated = new Date().toISOString()
        state.actionFeedback = {
          type: 'success',
          message: `Discharged bed ${updated.bedNumber} to CLEANING (v${updated.version})${admissionSuffix}.`,
        }
      })
      .addCase(dischargeBedThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.dischargingBedId = null
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? 'This bed changed since you opened the dialog. The grid has been refreshed — please verify the current patient and confirm again if needed.'
              : detail || 'Unable to discharge this bed.',
        }
      })

      .addCase(markBedReadyThunk.pending, (state, action) => {
        state.markingReadyBedId = action.meta.arg.bedId
        state.actionFeedback = null
      })
      .addCase(markBedReadyThunk.fulfilled, (state, action) => {
        const updated = action.payload
        state.markingReadyBedId = null
        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = null
            match.heldBy = null
            match.version = updated.version
          }
        }
        state.lastUpdated = new Date().toISOString()
        state.actionFeedback = {
          type: 'success',
          message: `Confirmed cleaning and marked bed ${updated.bedNumber} AVAILABLE (v${updated.version}).`,
        }
      })
      .addCase(markBedReadyThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.markingReadyBedId = null
        const status = action.payload?.status
        const detail = action.payload?.message
        state.actionFeedback = {
          type: status === 409 ? 'conflict' : 'error',
          message:
            status === 409
              ? `${detail || 'Bed is no longer in CLEANING state.'} Grid refreshed with latest PostgreSQL state.`
              : detail || 'Unable to mark this bed ready.',
        }
      })

      .addCase(togglePublicVisibilityThunk.pending, (state) => {
        state.isUpdatingVisibility = true
        state.actionFeedback = null
      })
      .addCase(togglePublicVisibilityThunk.fulfilled, (state, action) => {
        const updated = action.payload
        state.isUpdatingVisibility = false
        if (state.hospitalData) {
          state.hospitalData.publicStatusPaused = updated.publicStatusPaused
          state.hospitalData.publicPauseReason = updated.publicPauseReason || ''
          state.hospitalData.publicPausedAt = updated.publicPausedAt || null
        }
        state.lastUpdated = new Date().toISOString()
        state.actionFeedback = {
          type: 'success',
          message: updated.publicStatusPaused
            ? `Public bed availability for ${updated.hospitalCode} is now PAUSED.`
            : `Public bed availability for ${updated.hospitalCode} is now LIVE.`,
        }
      })
      .addCase(togglePublicVisibilityThunk.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.isUpdatingVisibility = false
        state.actionFeedback = {
          type: 'error',
          message:
            action.payload?.message ||
            'Unable to update public portal visibility.',
        }
      })
  },
})

export const { clearActionFeedback } = bedsSlice.actions
export default bedsSlice.reducer
