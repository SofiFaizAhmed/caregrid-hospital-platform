import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fetchCityAvailability } from '../services/api.js'
import {
  INITIAL_BED_FEED_STATE,
  applyBedFeedFailure,
  applyBedFeedSuccess,
  bedFeedReducer,
  beginBedFeedRequest,
  computeCityBedTotals,
  enterDemoMode,
  exitDemoMode,
} from './bedFeed.js'

const HOSP_A_LIVE = {
  id: 'hosp-001',
  name: 'City General Hospital',
  area: 'Central District',
  distanceKm: 2.4,
  emergencyPhone: '+91-11-2300-1001',
  beds: {
    icu: { available: 4, total: 10 },
    hdu: { available: 3, total: 8 },
    general: { available: 20, total: 50 },
  },
  avgOpdWaitMins: 20,
  status: 'NORMAL',
  publicStatusPaused: false,
  publicNotice: null,
  publicPausedAt: null,
}

const HOSP_B_LIVE = {
  id: 'hosp-002',
  name: 'Northside Care Center',
  area: 'North District',
  distanceKm: 4.5,
  emergencyPhone: '+91-11-2300-1002',
  beds: {
    icu: { available: 2, total: 6 },
    hdu: { available: 1, total: 4 },
    general: { available: 10, total: 30 },
  },
  avgOpdWaitMins: 30,
  status: 'NORMAL',
  publicStatusPaused: false,
  publicNotice: null,
  publicPausedAt: null,
}

const HOSP_B_PAUSED = {
  ...HOSP_B_LIVE,
  beds: {
    icu: { available: null, total: null },
    hdu: { available: null, total: null },
    general: { available: null, total: null },
  },
  status: 'PAUSED',
  publicStatusPaused: true,
  publicNotice: 'Manual audit in progress — call directly to confirm.',
  publicPausedAt: '2026-12-20T14:00:00Z',
}

describe('bedFeed state transitions & pause-safe totals', () => {
  it('transitions to offline with empty hospitals on initial network failure (never substitutes mock data)', () => {
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    assert.equal(state.mode, 'loading')

    state = applyBedFeedFailure(state, {
      requestSeq: 1,
      errorMessage: 'Failed to fetch',
    })

    assert.equal(state.mode, 'offline')
    assert.deepEqual(state.hospitals, [])
    assert.equal(state.hasLoadedLive, false)
    assert.equal(state.lastFetchedAt, null)
    assert.equal(state.serverUpdatedAt, null)
    assert.equal(state.errorMessage, 'Failed to fetch')
    assert.equal(state.isRefreshing, false)
  })

  it('transitions live -> stale on transient failure (retaining hospitals + timestamps) -> recovers to live', () => {
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    state = applyBedFeedSuccess(state, {
      requestSeq: 1,
      payload: {
        updatedAt: '2026-12-20T14:00:00Z',
        hospitals: [HOSP_A_LIVE, HOSP_B_LIVE],
      },
      fetchedAt: '2026-12-20T14:00:05Z',
    })

    assert.equal(state.mode, 'live')
    assert.equal(state.hospitals.length, 2)

    // Next poll fails transiently
    state = beginBedFeedRequest(state, 2)
    assert.equal(state.isRefreshing, true)
    assert.equal(state.mode, 'live')

    state = applyBedFeedFailure(state, {
      requestSeq: 2,
      errorMessage: 'Core API timeout',
    })

    assert.equal(state.mode, 'stale')
    assert.equal(state.hospitals.length, 2)
    assert.equal(state.lastFetchedAt, '2026-12-20T14:00:05Z')
    assert.equal(state.serverUpdatedAt, '2026-12-20T14:00:00Z')
    assert.equal(state.errorMessage, 'Core API timeout')
    assert.equal(state.isRefreshing, false)

    // Recovery poll succeeds
    state = beginBedFeedRequest(state, 3)
    state = applyBedFeedSuccess(state, {
      requestSeq: 3,
      payload: {
        updatedAt: '2026-12-20T14:00:30Z',
        hospitals: [HOSP_A_LIVE],
      },
      fetchedAt: '2026-12-20T14:00:35Z',
    })

    assert.equal(state.mode, 'live')
    assert.equal(state.hospitals.length, 1)
    assert.equal(state.lastFetchedAt, '2026-12-20T14:00:35Z')
    assert.equal(state.serverUpdatedAt, '2026-12-20T14:00:30Z')
    assert.equal(state.errorMessage, null)
  })

  it('handles pause and resume cycles while keeping paused counts null and excluded from totals', () => {
    // Live: both reporting
    const liveTotals = computeCityBedTotals([HOSP_A_LIVE, HOSP_B_LIVE])
    assert.equal(liveTotals.liveHospitalCount, 2)
    assert.equal(liveTotals.pausedHospitalCount, 0)
    assert.deepEqual(liveTotals.icu, { available: 6, total: 16 })
    assert.deepEqual(liveTotals.hdu, { available: 4, total: 12 })
    assert.deepEqual(liveTotals.general, { available: 30, total: 80 })

    // Pause hosp-002
    const pausedTotals = computeCityBedTotals([HOSP_A_LIVE, HOSP_B_PAUSED])
    assert.equal(pausedTotals.liveHospitalCount, 1)
    assert.equal(pausedTotals.pausedHospitalCount, 1)
    assert.deepEqual(pausedTotals.icu, { available: 4, total: 10 })
    assert.deepEqual(pausedTotals.hdu, { available: 3, total: 8 })
    assert.deepEqual(pausedTotals.general, { available: 20, total: 50 })
    assert.equal(HOSP_B_PAUSED.beds.icu.available, null)
    assert.equal(Number.isNaN(pausedTotals.icu.available), false)

    // Resume hosp-002 via reducer
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    state = bedFeedReducer(state, {
      type: 'REQUEST_SUCCESS',
      requestSeq: 1,
      payload: {
        updatedAt: '2026-12-20T14:01:00Z',
        hospitals: [HOSP_A_LIVE, HOSP_B_PAUSED],
      },
      fetchedAt: '2026-12-20T14:01:02Z',
    })
    assert.equal(state.hospitals[1].beds.icu.available, null)

    state = beginBedFeedRequest(state, 2)
    state = bedFeedReducer(state, {
      type: 'REQUEST_SUCCESS',
      requestSeq: 2,
      payload: {
        updatedAt: '2026-12-20T14:02:00Z',
        hospitals: [HOSP_A_LIVE, HOSP_B_LIVE],
      },
      fetchedAt: '2026-12-20T14:02:03Z',
    })
    const resumedTotals = computeCityBedTotals(state.hospitals)
    assert.equal(resumedTotals.liveHospitalCount, 2)
    assert.equal(resumedTotals.pausedHospitalCount, 0)
    assert.deepEqual(resumedTotals.icu, { available: 6, total: 16 })
  })

  it('discards outdated overlapping responses with older requestSeq', () => {
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    // Request #2 starts before #1 finishes
    state = beginBedFeedRequest(state, 2)

    // Request #2 completes first with newer data
    state = applyBedFeedSuccess(state, {
      requestSeq: 2,
      payload: {
        updatedAt: '2026-12-20T14:05:00Z',
        hospitals: [HOSP_B_LIVE],
      },
      fetchedAt: '2026-12-20T14:05:01Z',
    })
    assert.equal(state.hospitals[0].id, 'hosp-002')

    // Older request #1 resolves late — must be ignored
    const afterStaleSuccess = applyBedFeedSuccess(state, {
      requestSeq: 1,
      payload: {
        updatedAt: '2026-12-20T14:04:00Z',
        hospitals: [HOSP_A_LIVE],
      },
      fetchedAt: '2026-12-20T14:04:01Z',
    })
    assert.equal(afterStaleSuccess.hospitals[0].id, 'hosp-002')
    assert.equal(afterStaleSuccess.serverUpdatedAt, '2026-12-20T14:05:00Z')

    // Older request #1 failing late must also be ignored
    const afterStaleFailure = applyBedFeedFailure(afterStaleSuccess, {
      requestSeq: 1,
      errorMessage: 'Old error',
    })
    assert.equal(afterStaleFailure.mode, 'live')
    assert.equal(afterStaleFailure.errorMessage, null)
  })

  it('blocks late live responses in opt-in Demo Mode and exits cleanly back to loading', () => {
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    state = applyBedFeedFailure(state, {
      requestSeq: 1,
      errorMessage: 'Network offline',
    })
    assert.equal(state.mode, 'offline')

    // User opts into Demo Mode while request #2 might be in flight
    state = beginBedFeedRequest(state, 2)
    state = enterDemoMode(state, {
      demoHospitals: [HOSP_A_LIVE],
      demoUpdatedAt: '2026-12-18T18:00:00Z',
      nextRequestSeq: 3,
    })
    assert.equal(state.mode, 'demo')
    assert.equal(state.lastFetchedAt, null)
    assert.equal(state.hospitals[0].id, 'hosp-001')

    // Late live response from request #2 arrives while in demo mode — ignored
    const afterLateLive = applyBedFeedSuccess(state, {
      requestSeq: 2,
      payload: {
        updatedAt: '2026-12-20T14:10:00Z',
        hospitals: [HOSP_B_LIVE],
      },
      fetchedAt: '2026-12-20T14:10:05Z',
    })
    assert.equal(afterLateLive.mode, 'demo')
    assert.equal(afterLateLive.hospitals[0].id, 'hosp-001')
    assert.equal(afterLateLive.serverUpdatedAt, '2026-12-18T18:00:00Z')

    // Exit Demo Mode cleanly returns to loading with reset live state
    const exited = exitDemoMode(afterLateLive, { nextRequestSeq: 4 })
    assert.equal(exited.mode, 'loading')
    assert.deepEqual(exited.hospitals, [])
    assert.equal(exited.hasLoadedLive, false)
    assert.equal(exited.activeRequestSeq, 4)
    assert.equal(exited.demoTick, 0)
  })

  it('tracks client lastFetchedAt separately from Django serverUpdatedAt', () => {
    let state = beginBedFeedRequest(INITIAL_BED_FEED_STATE, 1)
    state = applyBedFeedSuccess(state, {
      requestSeq: 1,
      payload: {
        updatedAt: '2026-12-20T13:55:00Z',
        hospitals: [HOSP_A_LIVE],
      },
      fetchedAt: '2026-12-20T14:00:12Z',
    })

    assert.equal(state.serverUpdatedAt, '2026-12-20T13:55:00Z')
    assert.equal(state.lastFetchedAt, '2026-12-20T14:00:12Z')
    assert.notEqual(state.serverUpdatedAt, state.lastFetchedAt)
  })

  it('accepts valid 200 updatedAt: null empty/paused payloads and rejects malformed ones', async () => {
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ updatedAt: null, hospitals: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      const empty = await fetchCityAvailability()
      assert.equal(empty.updatedAt, null)
      assert.deepEqual(empty.hospitals, [])

      for (const badBody of [
        { updatedAt: null },
        { updatedAt: 42, hospitals: [] },
        { hospitals: [] },
      ]) {
        globalThis.fetch = async () =>
          new Response(JSON.stringify(badBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        await assert.rejects(() => fetchCityAvailability())
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
