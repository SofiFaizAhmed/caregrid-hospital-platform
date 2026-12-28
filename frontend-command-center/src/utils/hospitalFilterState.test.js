import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  advanceFilterEpoch,
  buildLocationStateWithFilters,
  createEpochTracker,
  createHospitalFilterSnapshot,
  flushFilterSnapshotBeforeNavigate,
  patchCurrentHistoryFilters,
  readHospitalFiltersForEpoch,
} from './hospitalFilterState.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf8')

function createMockHistory(initialState = { idx: 0, key: 'k0', usr: null }) {
  const calls = []
  return {
    state: initialState,
    calls,
    replaceState(...args) {
      calls.push(args)
      this.state = args[0]
    },
  }
}

describe('hospitalFilterState persistence, epoch isolation, and privacy', () => {
  it('generates a strictly new monotonic epoch on every transition including Guest -> User A -> Guest with repeated sessionId', () => {
    let tracker = createEpochTracker()
    tracker = advanceFilterEpoch(tracker, { sessionId: 0, username: null, signedIn: false })
    const guest1 = tracker.epochKey

    // Same guest session keeps identical epoch (e.g., StrictMode / remount)
    tracker = advanceFilterEpoch(tracker, { sessionId: 0, username: null, signedIn: false })
    assert.equal(tracker.epochKey, guest1)

    // Sign in as User A
    tracker = advanceFilterEpoch(tracker, { sessionId: 1, username: 'alice', signedIn: true })
    const alice1 = tracker.epochKey
    assert.notEqual(alice1, guest1)

    // Sign out back to Guest EVEN IF sessionId repeated as 0
    tracker = advanceFilterEpoch(tracker, { sessionId: 0, username: null, signedIn: false })
    const guest2 = tracker.epochKey
    assert.notEqual(guest2, guest1)
    assert.notEqual(guest2, alice1)

    // Sign in as User B
    tracker = advanceFilterEpoch(tracker, { sessionId: 1, username: 'bob', signedIn: true })
    const bob1 = tracker.epochKey
    assert.notEqual(bob1, alice1)
    assert.notEqual(bob1, guest2)

    // Sign back in as User A later — must never reuse alice1
    tracker = advanceFilterEpoch(tracker, { sessionId: 1, username: 'alice', signedIn: true })
    const alice2 = tracker.epochKey
    assert.notEqual(alice2, alice1)
    assert.notEqual(alice2, bob1)

    // Pressing Browser Back onto alice1 or guest1 snapshots while signed in as alice2 MUST be rejected
    const alice1State = buildLocationStateWithFilters(null, {
      epochKey: alice1,
      selectedCity: 'Mumbai, Maharashtra',
      searchQuery: 'Fort',
    })
    const rejected = readHospitalFiltersForEpoch({
      locationState: alice1State,
      currentEpochKey: alice2,
      fallbackCity: 'New Delhi',
    })
    assert.equal(rejected.isValidForEpoch, false)
    assert.equal(rejected.hasSnapshot, true)
    assert.deepEqual(rejected.filters, {
      selectedCity: 'New Delhi',
      searchQuery: '',
    })

    // Guest pressing Back onto User A's entry gets blank fallback
    const guestRejected = readHospitalFiltersForEpoch({
      locationState: alice1State,
      currentEpochKey: guest2,
      fallbackCity: '',
    })
    assert.equal(guestRejected.isValidForEpoch, false)
    assert.deepEqual(guestRejected.filters, {
      selectedCity: '',
      searchQuery: '',
    })
  })

  it('persists city and free-text search across same-epoch Directory <-> Simulation and Back/Forward', () => {
    const tracker = advanceFilterEpoch(createEpochTracker(), {
      sessionId: 0,
      username: null,
      signedIn: false,
    })
    const snapshot = createHospitalFilterSnapshot({
      epochKey: tracker.epochKey,
      selectedCity: '  Chhatrapati   Sambhajinagar (Aurangabad), Maharashtra ',
      searchQuery: 'CIDCO',
      // Extra sensitive-looking fields must be stripped unconditionally
      trackingCode: 'CG-0000-0000',
      password: 'never-store-this',
      latitude: 19.87,
      longitude: 75.34,
    })

    assert.deepEqual(Object.keys(snapshot).sort(), [
      'epochKey',
      'searchQuery',
      'selectedCity',
    ])
    assert.equal(
      snapshot.selectedCity,
      'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra'
    )
    assert.equal(snapshot.searchQuery, 'CIDCO')

    const navState = buildLocationStateWithFilters({ customFlag: true }, snapshot)
    assert.equal(navState.customFlag, true)

    const restored = readHospitalFiltersForEpoch({
      locationState: navState,
      currentEpochKey: tracker.epochKey,
      fallbackCity: '',
    })
    assert.equal(restored.isValidForEpoch, true)
    assert.deepEqual(restored.filters, {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'CIDCO',
    })
  })

  it('cancels pending debounce and flushes latest filters synchronously before immediate navigation', () => {
    const clearedIds = []
    const timerRef = { current: 42 }
    const historyApi = createMockHistory({
      idx: 1,
      key: 'dir-entry',
      usr: { existingUsrKey: 'keep-me' },
    })

    const nextState = flushFilterSnapshotBeforeNavigate({
      timerRef,
      clearTimerFn: (id) => clearedIds.push(id),
      existingState: historyApi.state.usr,
      snapshot: {
        epochKey: '1:0::0',
        selectedCity: 'Bengaluru, Karnataka',
        searchQuery: 'Hebbal',
      },
      historyApi,
    })

    // Debounce timer cancelled immediately
    assert.deepEqual(clearedIds, [42])
    assert.equal(timerRef.current, null)

    // Current history entry patched synchronously WITHOUT touching URL (only 2 args)
    assert.equal(historyApi.calls.length, 1)
    assert.equal(historyApi.calls[0].length, 2)
    assert.equal(historyApi.state.idx, 1)
    assert.equal(historyApi.state.key, 'dir-entry')
    assert.equal(historyApi.state.usr.existingUsrKey, 'keep-me')
    assert.deepEqual(historyApi.state.usr.hospitalFilters, {
      epochKey: '1:0::0',
      selectedCity: 'Bengaluru, Karnataka',
      searchQuery: 'Hebbal',
    })

    // Returned state for pushed route carries the exact same latest filters
    assert.equal(nextState.existingUsrKey, 'keep-me')
    assert.deepEqual(nextState.hospitalFilters, {
      epochKey: '1:0::0',
      selectedCity: 'Bengaluru, Karnataka',
      searchQuery: 'Hebbal',
    })

    // Standalone patch preserves existing wrapper state and omits URL arg
    assert.equal(
      patchCurrentHistoryFilters(
        { epochKey: '1:0::0', selectedCity: '', searchQuery: 'Fort' },
        historyApi
      ),
      true
    )
    assert.equal(historyApi.calls[1].length, 2)
    assert.equal(historyApi.state.usr.hospitalFilters.searchQuery, 'Fort')
  })

  it('wires HospitalsPage with zero URL search params or Web Storage while keeping tracker and controlled views intact', () => {
    const page = read('../pages/HospitalsPage.jsx')
    assert.equal(page.includes('localStorage'), false)
    assert.equal(page.includes('sessionStorage'), false)
    assert.equal(page.includes('?q='), false)
    assert.equal(page.includes("searchParams.set('q'"), false)
    assert.equal(page.includes('trackingCode'), false)
    assert.ok(page.includes('getSessionFilterEpochKey'))
    assert.ok(page.includes('flushFilterSnapshotBeforeNavigate'))
    assert.ok(page.includes('navigateWithFilters(pathname)'))
    assert.ok(page.includes("navigateWithFilters({ pathname, search: '?view=simulation' })"))
    assert.ok(page.includes('navigateWithFilters(buildOpdTrackerOpenTarget({ pathname, search }))'))
    assert.ok(page.includes('navigateWithFilters(buildOpdTrackerCloseTarget({ pathname, search }), {'))
    assert.ok(page.includes('selectedCity={activeFilters.selectedCity}'))
    assert.ok(page.includes('searchQuery={activeFilters.searchQuery}'))

    const dir = read('../components/HospitalDirectory.jsx')
    assert.ok(dir.includes('resolveCanonicalCityId(effectiveCity)'))
    assert.ok(dir.includes('queryInputRef.current?.focus({ preventScroll: true })'))

    const browser = read('../components/CityHospitalBrowser.jsx')
    assert.ok(browser.includes('isCityControlled'))
    assert.ok(browser.includes('isSearchControlled'))
    assert.ok(browser.includes('searchInputRef.current?.focus({ preventScroll: true })'))
    assert.equal(browser.includes('localStorage'), false)
    assert.equal(browser.includes('sessionStorage'), false)
  })
})
