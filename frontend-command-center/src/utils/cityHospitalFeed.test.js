import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyCityFeedFailure,
  applyCityFeedSuccess,
  beginCityFeedRequest,
  canFetchCityAvailability,
  computeCityBedTotals,
  createInitialCityFeedState,
  filterHospitalsByQuery,
  getHospitalStatusMeta,
  groupAndSummarizeByCity,
  normalizeCityName,
} from './cityHospitalFeed.js'

const HOSP_ND_LIVE = {
  id: 'nd-1',
  name: 'City General Hospital',
  area: 'Central District',
  city: 'New Delhi',
  beds: {
    icu: { available: 4, total: 10 },
    hdu: { available: 3, total: 8 },
    general: { available: 20, total: 50 },
  },
  avgOpdWaitMins: 20,
  status: 'NORMAL',
  publicStatusPaused: false,
}

const HOSP_ND_PAUSED = {
  id: 'nd-2',
  name: 'Northside Paused Clinic',
  area: 'North District',
  city: 'New Delhi',
  beds: {
    icu: { available: null, total: null },
    hdu: { available: null, total: null },
    general: { available: null, total: null },
  },
  avgOpdWaitMins: 30,
  status: 'PAUSED',
  publicStatusPaused: true,
}

const HOSP_PUNE_LIVE = {
  id: 'pn-1',
  name: 'Deccan Care Center',
  area: 'West Pune',
  city: 'Pune',
  beds: {
    icu: { available: 2, total: 6 },
    hdu: { available: 1, total: 4 },
    general: { available: 10, total: 30 },
  },
  avgOpdWaitMins: 15,
  status: 'NORMAL',
  publicStatusPaused: false,
}

describe('cityHospitalFeed helpers', () => {
  it('rejects blank, whitespace-only, null, and undefined cities', () => {
    for (const invalid of ['', '   ', '\t\n', null, undefined]) {
      assert.equal(canFetchCityAvailability(invalid), false)
    }
    assert.equal(canFetchCityAvailability('  New   Delhi  '), true)
    assert.equal(normalizeCityName('  New   Delhi  '), 'New Delhi')
    assert.equal(createInitialCityFeedState('   ').status, 'idle')
    assert.equal(createInitialCityFeedState('Pune').status, 'loading')
  })

  it('ignores delayed City A response after switching to City B (requestSeq + city match)', () => {
    let state = createInitialCityFeedState('New Delhi')
    state = beginCityFeedRequest(state, { requestId: 1, city: 'New Delhi' })

    // User switches to Pune before New Delhi responds
    state = beginCityFeedRequest(state, { requestId: 2, city: 'Pune' })
    assert.equal(state.selectedCity, 'Pune')
    assert.deepEqual(state.hospitals, [])
    assert.equal(state.status, 'loading')

    // Pune succeeds first
    state = applyCityFeedSuccess(state, {
      requestId: 2,
      city: 'Pune',
      payload: {
        updatedAt: '2026-12-22T16:00:00Z',
        hospitals: [HOSP_PUNE_LIVE],
      },
      fetchedAt: '2026-12-22T16:00:02Z',
    })
    assert.equal(state.status, 'live')
    assert.equal(state.hospitals[0].id, 'pn-1')

    // Delayed New Delhi response arrives with older requestId — discarded
    const afterLateOldCity = applyCityFeedSuccess(state, {
      requestId: 1,
      city: 'New Delhi',
      payload: {
        updatedAt: '2026-12-22T15:59:00Z',
        hospitals: [HOSP_ND_LIVE],
      },
      fetchedAt: '2026-12-22T15:59:05Z',
    })
    assert.equal(afterLateOldCity.selectedCity, 'Pune')
    assert.equal(afterLateOldCity.hospitals[0].id, 'pn-1')

    // Even a matching requestId for the wrong city is discarded
    const afterWrongCity = applyCityFeedSuccess(state, {
      requestId: 2,
      city: 'New Delhi',
      payload: {
        updatedAt: '2026-12-22T16:01:00Z',
        hospitals: [HOSP_ND_LIVE],
      },
      fetchedAt: '2026-12-22T16:01:02Z',
    })
    assert.equal(afterWrongCity.hospitals[0].id, 'pn-1')
  })

  it('transitions to offline on initial failure, stale after live load, and ignores outdated errors', () => {
    // Initial failure -> offline with empty hospitals
    let initial = createInitialCityFeedState('Pune')
    initial = beginCityFeedRequest(initial, { requestId: 1, city: 'Pune' })
    initial = applyCityFeedFailure(initial, {
      requestId: 1,
      city: 'Pune',
      errorMessage: 'Network down',
    })
    assert.equal(initial.status, 'offline')
    assert.deepEqual(initial.hospitals, [])
    assert.equal(initial.errorMessage, 'Network down')

    // Live -> failure -> stale (retaining hospitals + timestamps)
    let live = beginCityFeedRequest(initial, { requestId: 2, city: 'Pune' })
    live = applyCityFeedSuccess(live, {
      requestId: 2,
      city: 'Pune',
      payload: {
        updatedAt: '2026-12-22T16:05:00Z',
        hospitals: [HOSP_PUNE_LIVE],
      },
      fetchedAt: '2026-12-22T16:05:03Z',
    })
    assert.equal(live.status, 'live')

    // Outdated error from requestId 1 must be ignored
    const afterStaleError = applyCityFeedFailure(live, {
      requestId: 1,
      city: 'Pune',
      errorMessage: 'Old error',
    })
    assert.equal(afterStaleError.status, 'live')
    assert.equal(afterStaleError.errorMessage, null)

    // Current requestId 3 failure transitions to stale
    let failing = beginCityFeedRequest(live, { requestId: 3, city: 'Pune' })
    failing = applyCityFeedFailure(failing, {
      requestId: 3,
      city: 'Pune',
      errorMessage: 'Temporary timeout',
    })
    assert.equal(failing.status, 'stale')
    assert.equal(failing.hospitals.length, 1)
    assert.equal(failing.lastFetchedAt, '2026-12-22T16:05:03Z')
    assert.equal(failing.serverUpdatedAt, '2026-12-22T16:05:00Z')
  })

  it('excludes paused hospitals and null counts in computeCityBedTotals with zero NaNs', () => {
    const totals = computeCityBedTotals([HOSP_ND_LIVE, HOSP_ND_PAUSED])
    assert.equal(totals.liveCount, 1)
    assert.equal(totals.pausedCount, 1)
    assert.deepEqual(totals.icu, { available: 4, total: 10 })
    assert.deepEqual(totals.hdu, { available: 3, total: 8 })
    assert.deepEqual(totals.general, { available: 20, total: 50 })
    assert.equal(Number.isNaN(totals.icu.available), false)
    assert.equal(Number.isNaN(totals.hdu.total), false)
  })

  it('filters hospitals case-insensitively by name, area, or city', () => {
    const list = [HOSP_ND_LIVE, HOSP_ND_PAUSED, HOSP_PUNE_LIVE]
    assert.equal(filterHospitalsByQuery(list, 'central').length, 1)
    assert.equal(filterHospitalsByQuery(list, 'DECCAN')[0].id, 'pn-1')
    assert.equal(filterHospitalsByQuery(list, 'paused')[0].id, 'nd-2')
    assert.equal(filterHospitalsByQuery(list, '   ').length, 3)
  })

  it('separates totals by city and preserves paused count in groupAndSummarizeByCity', () => {
    const groups = groupAndSummarizeByCity([
      HOSP_ND_LIVE,
      HOSP_ND_PAUSED,
      HOSP_PUNE_LIVE,
      { ...HOSP_ND_LIVE, id: 'no-city', city: undefined },
    ])

    assert.deepEqual(
      groups.map((g) => g.city),
      ['New Delhi', 'Pune', 'Unspecified']
    )

    const [nd, pune, unspec] = groups
    assert.equal(nd.totals.liveCount, 1)
    assert.equal(nd.totals.pausedCount, 1)
    assert.deepEqual(nd.totals.icu, { available: 4, total: 10 })

    assert.equal(pune.totals.liveCount, 1)
    assert.equal(pune.totals.pausedCount, 0)
    assert.deepEqual(pune.totals.icu, { available: 2, total: 6 })

    assert.equal(unspec.hospitals[0].id, 'no-city')
  })

  it('distinguishes empty city, all-paused city, and live 0/10 hospital accurately', () => {
    const empty = computeCityBedTotals([])
    assert.equal(empty.isEmpty, true)
    assert.equal(empty.allPaused, false)
    assert.equal(empty.liveCount, 0)
    assert.equal(empty.pausedCount, 0)

    const allPaused = computeCityBedTotals([HOSP_ND_PAUSED])
    assert.equal(allPaused.isEmpty, false)
    assert.equal(allPaused.allPaused, true)
    assert.equal(allPaused.liveCount, 0)
    assert.equal(allPaused.pausedCount, 1)

    const zeroOpenLive = computeCityBedTotals([
      {
        id: 'nd-zero',
        name: 'Full Live Hospital',
        area: 'Central',
        status: 'CRITICAL',
        publicStatusPaused: false,
        beds: {
          icu: { available: 0, total: 10 },
          hdu: { available: 0, total: 4 },
          general: { available: 0, total: 20 },
        },
      },
    ])
    assert.equal(zeroOpenLive.isEmpty, false)
    assert.equal(zeroOpenLive.allPaused, false)
    assert.equal(zeroOpenLive.liveCount, 1)
    assert.deepEqual(zeroOpenLive.icu, { available: 0, total: 10 })
  })

  it('maps paused, known, and unknown statuses without defaulting unknown to Normal', () => {
    assert.equal(getHospitalStatusMeta(HOSP_ND_PAUSED).label, 'Availability Paused')
    assert.equal(getHospitalStatusMeta(HOSP_ND_PAUSED).isPaused, true)
    assert.equal(getHospitalStatusMeta({ status: 'NORMAL' }).label, 'Normal')
    assert.equal(getHospitalStatusMeta({ status: 'LIMITED' }).label, 'Limited')
    assert.equal(getHospitalStatusMeta({ status: 'BUSY' }).label, 'Busy')
    assert.equal(getHospitalStatusMeta({ status: 'HIGH_LOAD' }).label, 'High Load')
    assert.equal(getHospitalStatusMeta({ status: 'CRITICAL' }).label, 'Critical')
    assert.equal(getHospitalStatusMeta({ status: 'DIVERSION' }).label, 'Diversion')

    for (const badStatus of [undefined, null, '', 'WEIRD_STATE', 'STANDBY']) {
      const meta = getHospitalStatusMeta({ status: badStatus })
      assert.equal(meta.key, 'UNKNOWN')
      assert.equal(meta.label, 'Status Unknown')
      assert.match(meta.badgeClass, /secondary/)
    }
  })
})
