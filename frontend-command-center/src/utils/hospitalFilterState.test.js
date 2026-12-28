import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createHospitalFilterStore,
  normalizeFilterEntry,
  readFiltersForLocationKey,
  stagePendingViewFilters,
  syncFilterStoreAuth,
  writeFiltersForLocationKey,
} from './hospitalFilterState.js'
import { isOpdTrackerHash } from './opdTrackerToggle.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf8')

describe('hospitalFilterState heap Map store & tracker regression tests', () => {
  it('uses distinct sibling React keys in HospitalsPage so Track OPD never duplicates across open/close/Back/Forward', () => {
    const page = read('../pages/HospitalsPage.jsx')
    assert.ok(page.includes('key={`tracker-${sessionId}`}'))
    assert.ok(page.includes('key={`sim-${sessionId}`}'))
    assert.ok(page.includes('key={`dir-${sessionId}`}'))
    assert.equal(page.includes('key={sessionId}'), false, 'No duplicate shared key={sessionId} siblings')

    // Simulate Directory -> Track OPD -> Close -> Track OPD -> Back -> Forward
    const history = [
      { key: 'k1', hash: '' },
    ]
    let idx = 0
    const trackerCount = () => (isOpdTrackerHash(history[idx].hash) ? 1 : 0)

    assert.equal(trackerCount(), 0) // Directory
    history.push({ key: 'k2', hash: '#opd-tracker-heading' }); idx = 1
    assert.equal(trackerCount(), 1) // Track OPD
    history[idx] = { key: 'k3', hash: '' }
    assert.equal(trackerCount(), 0) // Close (replace)
    history.push({ key: 'k4', hash: '#opd-tracker-heading' }); idx = 2
    assert.equal(trackerCount(), 1) // Track OPD again
    idx = 1
    assert.equal(trackerCount(), 0) // Back
    idx = 2
    assert.equal(trackerCount(), 1) // Forward

    const tracker = read('../components/OpdTokenTracker.jsx')
    assert.ok(tracker.includes('abortActiveRequest()'))
  })

  it('stores filters exclusively in heap memory with zero history.replaceState, URL, or Web Storage leakage', () => {
    const stripComments = (src) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const helper = stripComments(read('./hospitalFilterState.js'))
    const page = stripComments(read('../pages/HospitalsPage.jsx'))
    for (const source of [helper, page]) {
      assert.equal(source.includes('replaceState'), false)
      assert.equal(source.includes('pushState'), false)
      assert.equal(source.includes('history.state'), false)
      assert.equal(source.includes('localStorage'), false)
      assert.equal(source.includes('sessionStorage'), false)
      assert.equal(source.includes('?q='), false)
      assert.equal(source.includes('setTimeout'), false, 'No debounce timer allowed')
    }

    const sanitized = normalizeFilterEntry({
      selectedCity: '  New   Delhi ',
      searchQuery: 'Dwarka',
      username: 'alice',
      trackingCode: 'CG-0000-0000',
      latitude: 28.6,
      longitude: 77.2,
    })
    assert.deepEqual(Object.keys(sanitized).sort(), ['searchQuery', 'selectedCity'])
    assert.deepEqual(sanitized, { selectedCity: 'New Delhi', searchQuery: 'Dwarka' })
  })

  it('keeps rapid synchronous edit -> Back -> edit -> Forward exact and StrictMode-safe with zero debounce race', () => {
    const store = createHospitalFilterStore()
    syncFilterStoreAuth(store, { sessionId: 0, username: null, signedIn: false })

    // Initial Directory entry k1
    assert.deepEqual(readFiltersForLocationKey(store, 'k1'), {
      selectedCity: '',
      searchQuery: '',
    })

    // User edits k1 synchronously
    writeFiltersForLocationKey(store, 'k1', {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'CIDCO',
    })

    // User switches to Simulation (k2) — stages pending filters
    stagePendingViewFilters(store, {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'CIDCO',
    })

    // React StrictMode double-render on k2: both renders read the exact same entry!
    const render1 = readFiltersForLocationKey(store, 'k2')
    const render2 = readFiltersForLocationKey(store, 'k2')
    assert.deepEqual(render1, {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'CIDCO',
    })
    assert.deepEqual(render2, render1)
    assert.equal(store.pendingViewFilters, null)

    // Edit k2 immediately, Back to k1, edit k1 immediately, Forward to k2
    writeFiltersForLocationKey(store, 'k2', {
      selectedCity: 'Mumbai, Maharashtra',
      searchQuery: 'Fort',
    })
    assert.deepEqual(readFiltersForLocationKey(store, 'k1'), {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'CIDCO',
    })
    writeFiltersForLocationKey(store, 'k1', {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'Jalna',
    })
    assert.deepEqual(readFiltersForLocationKey(store, 'k2'), {
      selectedCity: 'Mumbai, Maharashtra',
      searchQuery: 'Fort',
    })
    assert.deepEqual(readFiltersForLocationKey(store, 'k1'), {
      selectedCity: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      searchQuery: 'Jalna',
    })
  })

  it('clears the entire filter Map on account changes so cross-account Back returns clean defaults', () => {
    const store = createHospitalFilterStore()
    syncFilterStoreAuth(store, { sessionId: 1, username: 'alice', signedIn: true })
    writeFiltersForLocationKey(store, 'alice-k1', {
      selectedCity: 'Mumbai, Maharashtra',
      searchQuery: 'Saifee',
    })
    stagePendingViewFilters(store, {
      selectedCity: 'Mumbai, Maharashtra',
      searchQuery: 'Saifee',
    })

    // Same session is idempotent (StrictMode-safe)
    assert.equal(
      syncFilterStoreAuth(store, { sessionId: 1, username: 'alice', signedIn: true }),
      false
    )
    assert.equal(store.entries.size, 1)

    // Sign out back to Guest (even if sessionId repeated as 0) wipes Map & pending filters
    assert.equal(
      syncFilterStoreAuth(store, { sessionId: 0, username: null, signedIn: false }),
      true
    )
    assert.equal(store.entries.size, 0)
    assert.equal(store.pendingViewFilters, null)

    // Guest pressing Back onto alice-k1 gets clean blank default
    assert.deepEqual(
      readFiltersForLocationKey(store, 'alice-k1', { fallbackCity: '' }),
      { selectedCity: '', searchQuery: '' }
    )

    // Sign in as User B with savedCity='New Delhi' wipes Guest state
    syncFilterStoreAuth(store, { sessionId: 2, username: 'bob', signedIn: true })
    assert.deepEqual(
      readFiltersForLocationKey(store, 'alice-k1', { fallbackCity: 'New Delhi' }),
      { selectedCity: 'New Delhi', searchQuery: '' }
    )
  })
})
