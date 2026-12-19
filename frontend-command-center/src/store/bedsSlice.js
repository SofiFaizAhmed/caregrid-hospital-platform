import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import {
  ApiError,
  admitPatient,
  fetchCityAvailability,
  fetchHospitalBeds,
  holdHospitalBed,
} from '../services/api.js'
import { logout } from './authSlice.js'

const initialState = {
  hospitalData: null, // { hospitalCode, beds: [...] }
  cityData: null, // { updatedAt, hospitals: [...] }
  status: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  error: null,
  lastUpdated: null,
  holdingBedId: null,
  admittingBedId: null,
  actionFeedback: null, // { type: 'success' | 'conflict' | 'error', message: string } | null
}

export const loadHospitalBeds = createAsyncThunk(
  'beds/loadHospitalBeds',
  async (hospitalCode, { getState, signal, rejectWithValue }) => {
    const accessToken = getState().auth.accessToken
    if (!accessToken) {
      return rejectWithValue('Your session expired. Please sign in again.')
    }

    try {
      return await fetchHospitalBeds(hospitalCode, accessToken, signal)
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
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
  async (_, { signal, rejectWithValue }) => {
    try {
      return await fetchCityAvailability(signal)
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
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
    const state = getState()
    const accessToken = state.auth.accessToken
    if (!accessToken) {
      return rejectWithValue({
        status: 401,
        type: 'credentials',
        message: 'Your session expired. Please sign in again.',
      })
    }

    try {
      return await holdHospitalBed(bedId, accessToken)
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 409) {
          const hospitalCode =
            state.beds.hospitalData?.hospitalCode ||
            state.auth.user?.hospitalCode
          if (hospitalCode) {
            dispatch(loadHospitalBeds(hospitalCode))
          }
        }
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
    const state = getState()
    const accessToken = state.auth.accessToken
    if (!accessToken) {
      return rejectWithValue({
        status: 401,
        type: 'credentials',
        message: 'Your session expired. Please sign in again.',
      })
    }

    try {
      return await admitPatient({
        bedId,
        patientReference,
        idempotencyKey,
        accessToken,
      })
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 409) {
          const hospitalCode =
            state.beds.hospitalData?.hospitalCode ||
            state.auth.user?.hospitalCode
          if (hospitalCode) {
            dispatch(loadHospitalBeds(hospitalCode))
          }
        }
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
      // Multi-tenant hygiene: clear all hospital/city records immediately on sign-out.
      .addCase(logout, () => initialState)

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
        if (action.meta.aborted) {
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
        if (action.meta.aborted) {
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
  },
})

export const { clearActionFeedback } = bedsSlice.actions
export default bedsSlice.reducer
