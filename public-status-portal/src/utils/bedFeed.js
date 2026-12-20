import { deriveHospitalStatus } from './bedStatus.js'

export const BED_FEED_POLL_INTERVAL_MS = 15_000

export function isHospitalPaused(hospital) {
  return Boolean(
    hospital?.publicStatusPaused === true || hospital?.status === 'PAUSED'
  )
}

/**
 * Pure citywide bed aggregator.
 * Excludes paused hospitals and null/non-finite counts so totals never contain NaN.
 */
export function computeCityBedTotals(hospitals = []) {
  const list = Array.isArray(hospitals) ? hospitals : []
  let liveHospitalCount = 0
  let pausedHospitalCount = 0

  const totals = {
    icu: { available: 0, total: 0 },
    hdu: { available: 0, total: 0 },
    general: { available: 0, total: 0 },
  }

  for (const hospital of list) {
    if (isHospitalPaused(hospital)) {
      pausedHospitalCount += 1
      continue
    }

    liveHospitalCount += 1

    for (const key of ['icu', 'hdu', 'general']) {
      const category = hospital?.beds?.[key]
      if (category?.available == null || category?.total == null) {
        continue
      }
      const available = Number(category.available)
      const total = Number(category.total)
      if (!Number.isFinite(available) || !Number.isFinite(total)) {
        continue
      }

      totals[key].available += available
      totals[key].total += total
    }
  }

  return {
    liveHospitalCount,
    pausedHospitalCount,
    icu: totals.icu,
    hdu: totals.hdu,
    general: totals.general,
  }
}

export const INITIAL_BED_FEED_STATE = Object.freeze({
  mode: 'loading', // 'loading' | 'live' | 'stale' | 'offline' | 'demo'
  hospitals: [],
  lastFetchedAt: null, // Client timestamp when last successful API fetch finished
  serverUpdatedAt: null, // payload.updatedAt from Django API (or demo snapshot timestamp)
  errorMessage: null,
  isRefreshing: false,
  activeRequestSeq: 0,
  hasLoadedLive: false,
  demoTick: 0,
})

function cloneDemoHospitals(hospitals) {
  return hospitals.map((hospital) => ({
    ...hospital,
    beds: {
      icu: { ...hospital.beds.icu },
      hdu: { ...hospital.beds.hdu },
      general: { ...hospital.beds.general },
    },
    status: deriveHospitalStatus(hospital.beds.icu),
  }))
}

export function beginBedFeedRequest(state, requestSeq) {
  if (state.mode === 'demo') {
    return state
  }
  return {
    ...state,
    activeRequestSeq: requestSeq,
    isRefreshing: state.hasLoadedLive || state.mode === 'stale' || state.mode === 'offline',
    mode: state.hasLoadedLive ? state.mode : 'loading',
  }
}

export function applyBedFeedSuccess(
  state,
  { requestSeq, payload, fetchedAt }
) {
  // Ignore responses that belong to an older request or arrive while in Demo Mode.
  if (state.mode === 'demo' || requestSeq !== state.activeRequestSeq) {
    return state
  }

  return {
    ...state,
    mode: 'live',
    hospitals: Array.isArray(payload?.hospitals) ? payload.hospitals : [],
    lastFetchedAt: fetchedAt,
    serverUpdatedAt: payload?.updatedAt ?? null,
    errorMessage: null,
    isRefreshing: false,
    hasLoadedLive: true,
    demoTick: 0,
  }
}

export function applyBedFeedFailure(state, { requestSeq, errorMessage }) {
  // Ignore failures from outdated requests or while in Demo Mode.
  if (state.mode === 'demo' || requestSeq !== state.activeRequestSeq) {
    return state
  }

  const message =
    errorMessage || 'Unable to reach the CareGrid Core API right now.'

  // Never auto-substitute mock data: initial failure stays honestly offline.
  if (!state.hasLoadedLive) {
    return {
      ...state,
      mode: 'offline',
      hospitals: [],
      errorMessage: message,
      isRefreshing: false,
    }
  }

  // After a live load, keep last known hospitals visible and mark them stale.
  return {
    ...state,
    mode: 'stale',
    errorMessage: message,
    isRefreshing: false,
  }
}

export function enterDemoMode(state, { demoHospitals, demoUpdatedAt, nextRequestSeq }) {
  return {
    ...state,
    mode: 'demo',
    hospitals: cloneDemoHospitals(demoHospitals),
    lastFetchedAt: null,
    serverUpdatedAt: demoUpdatedAt,
    errorMessage: null,
    isRefreshing: false,
    activeRequestSeq: nextRequestSeq,
    demoTick: 0,
  }
}

export function applyDemoUpdate(state, { hospitals, updatedAt }) {
  if (state.mode !== 'demo') {
    return state
  }
  return {
    ...state,
    hospitals,
    serverUpdatedAt: updatedAt,
    demoTick: state.demoTick + 1,
  }
}

export function resetDemoMode(state, { demoHospitals, demoUpdatedAt }) {
  if (state.mode !== 'demo') {
    return state
  }
  return {
    ...state,
    hospitals: cloneDemoHospitals(demoHospitals),
    serverUpdatedAt: demoUpdatedAt,
    demoTick: 0,
  }
}

export function exitDemoMode(state, { nextRequestSeq }) {
  return {
    ...INITIAL_BED_FEED_STATE,
    mode: 'loading',
    activeRequestSeq: nextRequestSeq,
  }
}

export function bedFeedReducer(state, action) {
  switch (action.type) {
    case 'REQUEST_START':
      return beginBedFeedRequest(state, action.requestSeq)
    case 'REQUEST_SUCCESS':
      return applyBedFeedSuccess(state, action)
    case 'REQUEST_FAILURE':
      return applyBedFeedFailure(state, action)
    case 'ENTER_DEMO':
      return enterDemoMode(state, action)
    case 'DEMO_UPDATE':
      return applyDemoUpdate(state, action)
    case 'DEMO_RESET':
      return resetDemoMode(state, action)
    case 'EXIT_DEMO':
      return exitDemoMode(state, action)
    default:
      return state
  }
}

export function formatPortalTimestamp(isoString) {
  if (!isoString) {
    return null
  }
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })
}
