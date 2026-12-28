import { normalizeCityName } from './cityHospitalFeed.js'

/**
 * In-memory history filter state helpers for HospitalsPage.
 * - Keeps free-text search strictly in tab history memory (location.state), never in URLs or Web Storage.
 * - Tags every snapshot with a monotonic session epoch so Back/Forward can never restore another session's filters.
 */

export function createEpochTracker() {
  return { authSignature: null, seq: 0, epochKey: '' }
}

export function buildAuthSignature({
  sessionId = 0,
  username = null,
  signedIn = false,
} = {}) {
  return `${sessionId}:${username || ''}:${signedIn ? '1' : '0'}`
}

export function advanceFilterEpoch(tracker, authInfo) {
  const safeTracker = tracker || createEpochTracker()
  const authSignature = buildAuthSignature(authInfo)
  if (safeTracker.authSignature === authSignature && safeTracker.epochKey) {
    return safeTracker
  }
  const seq = (safeTracker.seq || 0) + 1
  return {
    authSignature,
    seq,
    epochKey: `${seq}:${authSignature}`,
  }
}

let moduleEpochTracker = createEpochTracker()

export function getSessionFilterEpochKey(authInfo) {
  moduleEpochTracker = advanceFilterEpoch(moduleEpochTracker, authInfo)
  return moduleEpochTracker.epochKey
}

export function createHospitalFilterSnapshot({
  epochKey,
  selectedCity = '',
  searchQuery = '',
} = {}) {
  return {
    epochKey: typeof epochKey === 'string' ? epochKey : '',
    selectedCity: normalizeCityName(selectedCity),
    searchQuery: typeof searchQuery === 'string' ? searchQuery : '',
  }
}

export function readHospitalFiltersForEpoch({
  locationState,
  currentEpochKey,
  fallbackCity = '',
} = {}) {
  const snapshot = locationState?.hospitalFilters
  const hasSnapshot = Boolean(snapshot && typeof snapshot === 'object')

  if (
    hasSnapshot &&
    typeof currentEpochKey === 'string' &&
    currentEpochKey.length > 0 &&
    snapshot.epochKey === currentEpochKey
  ) {
    return {
      filters: {
        selectedCity: normalizeCityName(snapshot.selectedCity),
        searchQuery: typeof snapshot.searchQuery === 'string' ? snapshot.searchQuery : '',
      },
      isValidForEpoch: true,
      hasSnapshot: true,
    }
  }

  return {
    filters: {
      selectedCity: normalizeCityName(fallbackCity),
      searchQuery: '',
    },
    isValidForEpoch: false,
    hasSnapshot,
  }
}

export function buildLocationStateWithFilters(existingState, snapshot) {
  const base =
    existingState && typeof existingState === 'object' ? { ...existingState } : {}
  return {
    ...base,
    hospitalFilters: createHospitalFilterSnapshot(snapshot),
  }
}

export function patchCurrentHistoryFilters(
  snapshot,
  historyApi = typeof window !== 'undefined' ? window.history : null
) {
  if (!historyApi || typeof historyApi.replaceState !== 'function') {
    return false
  }
  const currentState =
    historyApi.state && typeof historyApi.state === 'object'
      ? historyApi.state
      : {}
  const prevUsr =
    currentState.usr && typeof currentState.usr === 'object'
      ? currentState.usr
      : {}
  const nextState = {
    ...currentState,
    usr: buildLocationStateWithFilters(prevUsr, snapshot),
  }
  // Omit the 3rd arg so pathname, search, and hash stay completely untouched.
  historyApi.replaceState(nextState, '')
  return true
}

export function flushFilterSnapshotBeforeNavigate({
  timerRef,
  clearTimerFn = clearTimeout,
  existingState,
  snapshot,
  historyApi = typeof window !== 'undefined' ? window.history : null,
} = {}) {
  if (timerRef && timerRef.current !== null && timerRef.current !== undefined) {
    clearTimerFn(timerRef.current)
    timerRef.current = null
  }
  const cleanSnapshot = createHospitalFilterSnapshot(snapshot)
  patchCurrentHistoryFilters(cleanSnapshot, historyApi)
  return buildLocationStateWithFilters(existingState, cleanSnapshot)
}
