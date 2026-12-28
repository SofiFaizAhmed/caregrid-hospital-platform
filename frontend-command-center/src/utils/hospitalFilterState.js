import { normalizeCityName } from './cityHospitalFeed.js'

/**
 * Pure in-memory filter store keyed strictly by React Router's opaque `location.key`.
 * - Zero writes to `window.history.state`, URLs, `localStorage`, or `sessionStorage`.
 * - Synchronous reads/writes (no debounce race on rapid edit -> Back -> edit -> Forward).
 * - Full `.clear()` on every auth/account transition blocks cross-account Browser Back.
 * - Reloading the page always starts clean because the Map lives only in tab heap memory.
 */

export function buildAuthSignature({
  sessionId = 0,
  username = null,
  signedIn = false,
} = {}) {
  return `${sessionId}:${username || ''}:${signedIn ? '1' : '0'}`
}

export function normalizeFilterEntry({ selectedCity = '', searchQuery = '' } = {}) {
  return {
    selectedCity: normalizeCityName(selectedCity),
    searchQuery: typeof searchQuery === 'string' ? searchQuery : '',
  }
}

export function createHospitalFilterStore() {
  return {
    authSignature: null,
    entries: new Map(),
    pendingViewFilters: null,
  }
}

/**
 * Clear the entire store whenever the active account/session changes.
 * Idempotent within the same session so React StrictMode double-renders stay safe.
 */
export function syncFilterStoreAuth(store, authInfo) {
  const nextSignature = buildAuthSignature(authInfo)
  if (store.authSignature === nextSignature) {
    return false
  }
  store.authSignature = nextSignature
  store.entries.clear()
  store.pendingViewFilters = null
  return true
}

/**
 * Read the filter entry for `locationKey`, seeding once from `pendingViewFilters`
 * or `fallbackCity`. Stores into the Map FIRST so StrictMode's 2nd render reads the
 * exact same entry from `store.entries.get(locationKey)` instead of seeing null.
 */
export function readFiltersForLocationKey(
  store,
  locationKey,
  { fallbackCity = '' } = {}
) {
  const key = typeof locationKey === 'string' && locationKey ? locationKey : 'default'
  if (store.entries.has(key)) {
    return store.entries.get(key)
  }

  const seeded = store.pendingViewFilters
    ? normalizeFilterEntry(store.pendingViewFilters)
    : normalizeFilterEntry({ selectedCity: fallbackCity, searchQuery: '' })
  store.entries.set(key, seeded)
  store.pendingViewFilters = null
  return seeded
}

export function writeFiltersForLocationKey(store, locationKey, filters) {
  const key = typeof locationKey === 'string' && locationKey ? locationKey : 'default'
  const clean = normalizeFilterEntry(filters)
  store.entries.set(key, clean)
  return clean
}

export function stagePendingViewFilters(store, filters) {
  const clean = normalizeFilterEntry(filters)
  store.pendingViewFilters = clean
  return clean
}

export const sharedHospitalFilterStore = createHospitalFilterStore()
