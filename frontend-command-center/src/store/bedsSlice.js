import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import {
  ApiError,
  fetchCityAvailability,
  fetchHospitalBeds,
} from '../services/api.js'
import { logout } from './authSlice.js'

const initialState = {
  hospitalData: null, // { hospitalCode, beds: [...] }
  cityData: null, // { updatedAt, hospitals: [...] }
  status: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  error: null,
  lastUpdated: null,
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

const bedsSlice = createSlice({
  name: 'beds',
  initialState,
  reducers: {},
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
  },
})

export default bedsSlice.reducer
