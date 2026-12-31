import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import {
  ApiError,
  admitPatient,
  dischargeBed,
  fetchHospitalBeds,
  fetchPublicCities,
  fetchPublicCityAvailability,
  holdHospitalBed,
  markBedReady,
  releaseBedHold,
  updateHospitalPublicVisibility,
} from '../services/api.js'
import {
  canFetchCityAvailability,
  normalizeCityName,
} from '../utils/cityHospitalFeed.js'
import { executeWithAuthRefresh } from './authRefresh.js'
import {
  expireSession,
  lockSession,
  loginAndLoadProfile,
  logout,
} from './authSlice.js'

const initialState = {
  hospitalData: null, // { hospitalCode, beds: [...], pendingCheckCount, summary, wards }
  pendingCheckCount: 0,
  capacitySummary: null,
  wards: [],
  cityOverviewCities: [],
  cityOverviewCitiesLoading: false,
  cityOverviewCitiesError: null,
  cityOverviewSelectedCity: '',
  cityOverviewRequestSeq: 0,
  cityOverviewActiveRequestId: null,
  cityOverviewLastFetchedAt: null,
  cityOverviewUpdatedAt: null,
  cityOverviewHospitals: [],
  cityOverviewStatus: 'idle', // 'idle' | 'loading' | 'loaded' | 'error'
  cityOverviewError: null,
  status: 'idle', // 'idle' | 'loading' | 'succeeded' | 'failed'
  error: null,
  isStale: false,
  isQuietRefreshing: false,
  activeBedsRequestId: null,
  bedsMutationEpoch: 0,
  bedsFetchStartEpoch: 0,
  lastCheckedAt: null,
  lastServerUpdatedAt: null,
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

function emptyCounts() {
  return {
    physicalCapacity: 0,
    operationalCapacity: 0,
    availableCount: 0,
    pendingCount: 0,
    heldCount: 0,
    occupiedCount: 0,
    cleaningCount: 0,
  }
}

function applyStatusToCounts(counts, bedStatus) {
  counts.physicalCapacity += 1
  if (bedStatus === 'PENDING_CHECK') {
    counts.pendingCount += 1
  } else {
    counts.operationalCapacity += 1
    if (bedStatus === 'AVAILABLE') {
      counts.availableCount += 1
    } else if (bedStatus === 'HELD') {
      counts.heldCount += 1
    } else if (bedStatus === 'OCCUPIED') {
      counts.occupiedCount += 1
    } else if (bedStatus === 'CLEANING') {
      counts.cleaningCount += 1
    }
  }
}

// Only the server can timestamp a bed change. A write may finish after a newer one.
function recordBedChange(state, bed, updatedAt) {
  bed.updatedAt = updatedAt ?? null
  if (!updatedAt || !state.lastServerUpdatedAt || Date.parse(updatedAt) >= Date.parse(state.lastServerUpdatedAt)) {
    state.lastServerUpdatedAt = bed.updatedAt
    state.hospitalData.updatedAt = bed.updatedAt
    state.lastUpdated = bed.updatedAt
  }
}

function syncCapacityFromBeds(state) {
  const beds = state.hospitalData?.beds
  if (!Array.isArray(beds)) {
    return
  }
  const summary = emptyCounts()
  const wardCountsByKey = new Map()
  for (const bed of beds) {
    applyStatusToCounts(summary, bed.status)
    const key = `${bed.wardType}::${bed.wardName}`
    if (!wardCountsByKey.has(key)) {
      wardCountsByKey.set(key, emptyCounts())
    }
    applyStatusToCounts(wardCountsByKey.get(key), bed.status)
  }
  state.pendingCheckCount = summary.pendingCount
  state.capacitySummary = summary
  if (Array.isArray(state.wards)) {
    state.wards = state.wards.map((ward) => {
      const key = `${ward.wardType}::${ward.name}`
      const next = wardCountsByKey.get(key) || emptyCounts()
      return { ...ward, ...next }
    })
  }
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

function unpackBedsArg(arg) {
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

export const loadHospitalBeds = createAsyncThunk(
  'beds/loadHospitalBeds',
  async (
    arg,
    { getState, dispatch, requestId, signal, rejectWithValue }
  ) => {
    const { hospitalCode } = unpackBedsArg(arg)
    const requestSessionId = getState().auth.sessionId
    const startedMutationEpoch = getState().beds.bedsMutationEpoch
    try {
      const data = await executeWithAuthRefresh(
        { getState, dispatch },
        (token) => fetchHospitalBeds(hospitalCode, token, signal)
      )
      const latest = getState()
      if (latest.auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      if (
        latest.beds.activeBedsRequestId !== requestId ||
        latest.beds.bedsMutationEpoch !== startedMutationEpoch
      ) {
        return rejectWithValue({ staleBedsRead: true })
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      const latest = getState()
      if (
        latest.beds.activeBedsRequestId !== requestId ||
        latest.beds.bedsMutationEpoch !== startedMutationEpoch
      ) {
        return rejectWithValue({ staleBedsRead: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue(error.message)
      }
      return rejectWithValue('Unable to load hospital beds right now.')
    }
  }
)

export const loadCityOverviewCities = createAsyncThunk(
  'beds/loadCityOverviewCities',
  async (_, { getState, signal, rejectWithValue }) => {
    const requestSessionId = getState().auth.sessionId
    try {
      const data = await fetchPublicCities({ signal })
      if (getState().auth.sessionId !== requestSessionId) {
        return rejectWithValue({ staleSession: true })
      }
      return data.cities
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue({ message: error.message })
      }
      return rejectWithValue({ message: 'Unable to load available cities.' })
    }
  }
)

export const loadCityOverview = createAsyncThunk(
  'beds/loadCityOverview',
  async (rawCity, { getState, requestId, signal, rejectWithValue }) => {
    const requestedCity = normalizeCityName(rawCity)
    if (!canFetchCityAvailability(requestedCity)) {
      return rejectWithValue({ skippedBlankCity: true })
    }

    const requestSessionId = getState().auth.sessionId
    const isStale = () => {
      const state = getState()
      return (
        state.auth.sessionId !== requestSessionId ||
        state.beds.cityOverviewActiveRequestId !== requestId ||
        normalizeCityName(state.beds.cityOverviewSelectedCity).toLowerCase() !==
          requestedCity.toLowerCase()
      )
    }

    try {
      const data = await fetchPublicCityAvailability(requestedCity, { signal })
      if (isStale()) {
        return rejectWithValue({ staleCityOverview: true })
      }
      return {
        city: requestedCity,
        updatedAt: data.updatedAt,
        fetchedAt: new Date().toISOString(),
        hospitals: data.hospitals,
      }
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) {
        throw error
      }
      if (isStaleSessionError(error, getState, requestSessionId)) {
        return rejectWithValue({ staleSession: true })
      }
      if (isStale()) {
        return rejectWithValue({ staleCityOverview: true })
      }
      if (error instanceof ApiError) {
        return rejectWithValue({ message: error.message })
      }
      return rejectWithValue({
        message: 'Unable to load city hospital availability right now.',
      })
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
  return Boolean(
    action.meta.aborted ||
      action.payload?.staleSession ||
      action.payload?.staleBedsRead
  )
}

function invalidatePendingBedsRead(state) {
  state.bedsMutationEpoch += 1
  state.activeBedsRequestId = null
  state.isQuietRefreshing = false
  if (state.status === 'loading') {
    state.status = state.hospitalData ? 'succeeded' : 'idle'
  }
}

const bedsSlice = createSlice({
  name: 'beds',
  initialState,
  reducers: {
    clearActionFeedback(state) {
      state.actionFeedback = null
    },
    markBedsMutated(state) {
      invalidatePendingBedsRead(state)
    },
    selectCityOverviewCity(state, action) {
      const normalized = normalizeCityName(action.payload)
      state.cityOverviewSelectedCity = normalized
      state.cityOverviewRequestSeq += 1
      state.cityOverviewActiveRequestId = null
      state.cityOverviewHospitals = []
      state.cityOverviewLastFetchedAt = null
      state.cityOverviewUpdatedAt = null
      state.cityOverviewError = null
      state.cityOverviewStatus = normalized ? 'loading' : 'idle'
    },
  },
  extraReducers: (builder) => {
    builder
      // Multi-tenant hygiene: wipe all bed/city records on every session transition.
      .addCase(loginAndLoadProfile.fulfilled, () => initialState)
      .addCase(logout, () => initialState)
      .addCase(expireSession, () => initialState)
      .addCase(lockSession, () => initialState)

      .addCase(loadHospitalBeds.pending, (state, action) => {
        const { quiet } = unpackBedsArg(action.meta.arg)
        state.activeBedsRequestId = action.meta.requestId
        state.bedsFetchStartEpoch = state.bedsMutationEpoch
        if (quiet && state.hospitalData) {
          state.isQuietRefreshing = true
        } else {
          state.status = 'loading'
          state.error = null
        }
      })
      .addCase(loadHospitalBeds.fulfilled, (state, action) => {
        const expectedHospital = state.hospitalData?.hospitalCode
        const matchesHospital =
          !expectedHospital ||
          !action.payload?.hospitalCode ||
          action.payload.hospitalCode === expectedHospital ||
          unpackBedsArg(action.meta.arg).hospitalCode ===
            action.payload.hospitalCode
        if (
          action.meta.requestId !== state.activeBedsRequestId ||
          state.bedsFetchStartEpoch !== state.bedsMutationEpoch ||
          !matchesHospital
        ) {
          return
        }
        state.activeBedsRequestId = null
        state.isQuietRefreshing = false
        state.status = 'succeeded'
        state.isStale = false
        state.hospitalData = action.payload
        state.pendingCheckCount =
          typeof action.payload.pendingCheckCount === 'number'
            ? action.payload.pendingCheckCount
            : 0
        state.capacitySummary = action.payload.summary || null
        state.wards = Array.isArray(action.payload.wards)
          ? action.payload.wards
          : []
        if (!state.capacitySummary) {
          syncCapacityFromBeds(state)
        }
        state.error = null
        state.lastCheckedAt = new Date().toISOString()
        state.lastServerUpdatedAt =
          action.payload?.updatedAt ?? action.payload?.lastUpdated ?? null
        state.lastUpdated = state.lastServerUpdatedAt
      })
      .addCase(loadHospitalBeds.rejected, (state, action) => {
        if (
          shouldIgnoreRejected(action) ||
          action.meta.requestId !== state.activeBedsRequestId ||
          state.bedsFetchStartEpoch !== state.bedsMutationEpoch
        ) {
          return
        }
        state.activeBedsRequestId = null
        state.isQuietRefreshing = false
        state.status = 'failed'
        state.error = action.payload || 'Unable to load hospital beds.'
        if (state.hospitalData) {
          state.isStale = true
        }
      })

      .addCase(loadCityOverviewCities.pending, (state) => {
        state.cityOverviewCitiesLoading = true
        state.cityOverviewCitiesError = null
      })
      .addCase(loadCityOverviewCities.fulfilled, (state, action) => {
        state.cityOverviewCitiesLoading = false
        state.cityOverviewCities = action.payload
        state.cityOverviewCitiesError = null
      })
      .addCase(loadCityOverviewCities.rejected, (state, action) => {
        if (shouldIgnoreRejected(action)) {
          return
        }
        state.cityOverviewCitiesLoading = false
        state.cityOverviewCitiesError =
          action.payload?.message || 'Unable to load available cities.'
      })

      .addCase(loadCityOverview.pending, (state, action) => {
        const argCity = normalizeCityName(action.meta.arg)
        if (!canFetchCityAvailability(argCity)) {
          return
        }
        const isDifferentCity =
          argCity.toLowerCase() !==
          normalizeCityName(state.cityOverviewSelectedCity).toLowerCase()
        if (isDifferentCity) {
          state.cityOverviewSelectedCity = argCity
          state.cityOverviewHospitals = []
          state.cityOverviewLastFetchedAt = null
          state.cityOverviewUpdatedAt = null
        }
        state.cityOverviewRequestSeq += 1
        state.cityOverviewActiveRequestId = action.meta.requestId
        state.cityOverviewStatus = 'loading'
        state.cityOverviewError = null
      })
      .addCase(loadCityOverview.fulfilled, (state, action) => {
        const matchesRequest =
          action.meta.requestId === state.cityOverviewActiveRequestId
        const matchesCity =
          normalizeCityName(action.payload.city).toLowerCase() ===
          normalizeCityName(state.cityOverviewSelectedCity).toLowerCase()
        if (!matchesRequest || !matchesCity) {
          return
        }
        state.cityOverviewStatus = 'loaded'
        state.cityOverviewHospitals = action.payload.hospitals
        state.cityOverviewUpdatedAt = action.payload.updatedAt
        state.cityOverviewLastFetchedAt = action.payload.fetchedAt
        state.cityOverviewError = null
        state.cityOverviewActiveRequestId = null
        state.hospitalData = null
        state.lastUpdated = action.payload.updatedAt
      })
      .addCase(loadCityOverview.rejected, (state, action) => {
        if (
          shouldIgnoreRejected(action) ||
          action.payload?.staleCityOverview ||
          action.payload?.skippedBlankCity ||
          action.meta.requestId !== state.cityOverviewActiveRequestId
        ) {
          return
        }
        state.cityOverviewStatus = 'error'
        state.cityOverviewError =
          action.payload?.message ||
          'Unable to load city hospital availability.'
        state.cityOverviewActiveRequestId = null
      })

      .addCase(holdBed.pending, (state, action) => {
        state.holdingBedId = action.meta.arg
        state.actionFeedback = null
      })
      .addCase(holdBed.fulfilled, (state, action) => {
        const updated = action.payload
        state.holdingBedId = null
        invalidatePendingBedsRead(state)

        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = updated.holdExpiresAt
            match.version = updated.version
            recordBedChange(state, match, updated.updatedAt)
            match.heldBy = updated.heldBy
          }
          syncCapacityFromBeds(state)
        }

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
        invalidatePendingBedsRead(state)

        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === admission.bedId
          )
          if (match) {
            match.status = 'OCCUPIED'
            match.holdExpiresAt = null
            match.heldBy = null
            match.activeAdmissionId = admission.id
            recordBedChange(state, match, admission.bedUpdatedAt)
            if (typeof admission.bedVersion === 'number') {
              match.version = admission.bedVersion
            }
          }
          syncCapacityFromBeds(state)
        }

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
        invalidatePendingBedsRead(state)
        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = null
            match.heldBy = null
            match.version = updated.version
            recordBedChange(state, match, updated.updatedAt)
          }
          syncCapacityFromBeds(state)
        }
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
        invalidatePendingBedsRead(state)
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
            recordBedChange(state, match, updated.updatedAt)
          }
          syncCapacityFromBeds(state)
        }
        const closedCount = Array.isArray(updated.dischargedAdmissionIds)
          ? updated.dischargedAdmissionIds.length
          : 0
        const admissionSuffix =
          closedCount > 0
            ? ` (${closedCount} admission record${closedCount === 1 ? '' : 's'} closed)`
            : ' (no open admission record)'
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
        invalidatePendingBedsRead(state)
        if (state.hospitalData && Array.isArray(state.hospitalData.beds)) {
          const match = state.hospitalData.beds.find(
            (bed) => bed.id === updated.id
          )
          if (match) {
            match.status = updated.status
            match.holdExpiresAt = null
            match.heldBy = null
            match.version = updated.version
            recordBedChange(state, match, updated.updatedAt)
          }
          syncCapacityFromBeds(state)
        }
        state.actionFeedback = {
          type: 'success',
          message: `Verified readiness and marked bed ${updated.bedNumber} AVAILABLE (v${updated.version}).`,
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
              ? `${detail || 'Bed is no longer awaiting cleaning or readiness verification.'} Grid refreshed with latest PostgreSQL state.`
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
        invalidatePendingBedsRead(state)
        if (state.hospitalData) {
          state.hospitalData.publicStatusPaused = updated.publicStatusPaused
          state.hospitalData.publicPauseReason = updated.publicPauseReason || ''
          state.hospitalData.publicPausedAt = updated.publicPausedAt || null
        }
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

export const {
  clearActionFeedback,
  markBedsMutated,
  selectCityOverviewCity,
} = bedsSlice.actions
export default bedsSlice.reducer
