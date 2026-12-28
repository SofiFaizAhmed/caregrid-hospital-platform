import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ApiError,
  fetchPublicCities,
  fetchPublicCityAvailability,
} from '../services/api.js'
import {
  applyCityFeedFailure,
  applyCityFeedSuccess,
  beginCityFeedRequest,
  canFetchCityAvailability,
  computeCityBedTotals,
  createInitialCityFeedState,
  filterHospitalsByQuery,
  formatSimulatedCountSummary,
  getCityFeedBadge,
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

  it('accepts valid 200 updatedAt: null empty/paused payloads and rejects genuinely malformed ones', async () => {
    const originalFetch = globalThis.fetch
    try {
      // Valid empty city payload
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ updatedAt: null, hospitals: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      const empty = await fetchPublicCityAvailability('Aurangabad, Bihar')
      assert.equal(empty.updatedAt, null)
      assert.deepEqual(empty.hospitals, [])

      // Valid all-paused city payload
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ updatedAt: null, hospitals: [HOSP_ND_PAUSED] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      const paused = await fetchPublicCityAvailability('New Delhi')
      assert.equal(paused.updatedAt, null)
      assert.equal(paused.hospitals[0].status, 'PAUSED')

      // Genuinely malformed payloads still reject
      for (const badBody of [
        { updatedAt: null },
        { updatedAt: 12345, hospitals: [] },
        { hospitals: [] },
        { updatedAt: null, hospitals: 'nope' },
      ]) {
        globalThis.fetch = async () =>
          new Response(JSON.stringify(badBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        await assert.rejects(() => fetchPublicCityAvailability('New Delhi'))
      }

      // CITY_AMBIGUOUS preserves structured code & candidates
      const candidates = [
        {
          cityId: 'chhatrapati-sambhajinagar-mh',
          name: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
          state: 'Maharashtra',
        },
        {
          cityId: 'aurangabad-br',
          name: 'Aurangabad, Bihar',
          state: 'Bihar',
        },
      ]
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            code: 'CITY_AMBIGUOUS',
            detail: 'Multiple cities match Aurangabad.',
            candidates,
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
      await assert.rejects(
        () => fetchPublicCityAvailability('Aurangabad'),
        (err) => {
          assert.ok(err instanceof ApiError)
          assert.equal(err.status, 400)
          assert.equal(err.code, 'CITY_AMBIGUOUS')
          assert.deepEqual(err.candidates, candidates)
          return true
        }
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('clears prior numeric counts on all-paused update and enters ambiguous state without offline fallback', () => {
    let state = createInitialCityFeedState('New Delhi')
    state = beginCityFeedRequest(state, { requestId: 1, city: 'New Delhi' })
    state = applyCityFeedSuccess(state, {
      requestId: 1,
      city: 'New Delhi',
      payload: {
        updatedAt: '2026-12-26T10:00:00Z',
        hospitals: [HOSP_ND_LIVE],
      },
      fetchedAt: '2026-12-26T10:00:02Z',
    })
    assert.deepEqual(computeCityBedTotals(state.hospitals).icu, {
      available: 4,
      total: 10,
    })

    // All-paused response with updatedAt: null immediately clears numeric counts
    state = beginCityFeedRequest(state, { requestId: 2, city: 'New Delhi' })
    state = applyCityFeedSuccess(state, {
      requestId: 2,
      city: 'New Delhi',
      payload: {
        updatedAt: null,
        hospitals: [HOSP_ND_PAUSED],
      },
      fetchedAt: '2026-12-26T10:00:15Z',
    })
    assert.equal(state.status, 'live')
    assert.equal(state.serverUpdatedAt, null)
    const afterTotals = computeCityBedTotals(state.hospitals)
    assert.equal(afterTotals.allPaused, true)
    assert.equal(afterTotals.liveCount, 0)
    assert.equal(afterTotals.pausedCount, 1)
    assert.deepEqual(afterTotals.icu, { available: 0, total: 0 })

    // CITY_AMBIGUOUS transitions cleanly to 'ambiguous' (not 'offline') with empty hospitals
    const candidates = [
      { cityId: 'chhatrapati-sambhajinagar-mh', name: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra', state: 'Maharashtra' },
      { cityId: 'aurangabad-br', name: 'Aurangabad, Bihar', state: 'Bihar' },
    ]
    let ambig = createInitialCityFeedState('Aurangabad')
    ambig = beginCityFeedRequest(ambig, { requestId: 1, city: 'Aurangabad' })
    ambig = applyCityFeedFailure(ambig, {
      requestId: 1,
      city: 'Aurangabad',
      errorCode: 'CITY_AMBIGUOUS',
      candidates,
      errorMessage: 'Please specify the state.',
    })
    assert.equal(ambig.status, 'ambiguous')
    assert.deepEqual(ambig.hospitals, [])
    assert.deepEqual(ambig.ambiguousCandidates, candidates)
  })

  it('shows Simulation · Updates every 15s only for active demo data and never implies real-time reporting for other states', () => {
    for (const status of ['idle', 'loading', 'ambiguous', 'stale', 'offline']) {
      const badge = getCityFeedBadge({
        status,
        totals: computeCityBedTotals([HOSP_ND_LIVE]),
      })
      assert.equal(badge.label.includes('Updates every 15s'), false, status)
      assert.equal(/live/i.test(badge.label), false, status)
    }

    const emptyBadge = getCityFeedBadge({
      status: 'live',
      totals: computeCityBedTotals([]),
    })
    assert.equal(/live|updates every 15s/i.test(emptyBadge.label), false)
    assert.equal(/success/.test(emptyBadge.className), false)

    const pausedBadge = getCityFeedBadge({
      status: 'live',
      totals: computeCityBedTotals([HOSP_ND_PAUSED]),
    })
    assert.equal(/live|updates every 15s/i.test(pausedBadge.label), false)
    assert.equal(/success/.test(pausedBadge.className), false)

    const ambigBadge = getCityFeedBadge({
      status: 'ambiguous',
      totals: computeCityBedTotals([]),
    })
    assert.match(ambigBadge.label, /choose a state/i)
    assert.equal(/live|updates every 15s/i.test(ambigBadge.label), false)

    const activeDemoBadge = getCityFeedBadge({
      status: 'live',
      totals: computeCityBedTotals([HOSP_ND_LIVE]),
    })
    assert.equal(activeDemoBadge.label, 'Simulation · Updates every 15s')
    assert.equal(/live/i.test(activeDemoBadge.label), false)
    assert.match(activeDemoBadge.className, /success/)
  })

  it('fetchPublicCities preserves cities and safely normalizes cityOptions', async () => {
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            cities: ['New Delhi'],
            cityOptions: [
              { cityId: 'new-delhi', name: 'New Delhi', state: 'Delhi' },
              { broken: true },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      const withOpts = await fetchPublicCities()
      assert.deepEqual(withOpts.cities, ['New Delhi'])
      assert.deepEqual(withOpts.cityOptions, [
        { cityId: 'new-delhi', name: 'New Delhi', state: 'Delhi' },
      ])

      // Legacy backend response without cityOptions stays backward-compatible
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ cities: ['New Delhi'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      const legacy = await fetchPublicCities()
      assert.deepEqual(legacy.cities, ['New Delhi'])
      assert.deepEqual(legacy.cityOptions, [])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('distinguishes filtered simulated match counts from city-wide simulated bed totals and handles all-city idle vs empty search', () => {
    const filteredOne = formatSimulatedCountSummary({
      filteredCount: 1,
      totalLiveCount: 5,
      pausedCount: 0,
      hasSearchQuery: true,
    })
    assert.equal(filteredOne.matchLabel, '1 simulated hospital matching your search')
    assert.equal(filteredOne.isFiltered, true)
    assert.equal(
      filteredOne.totalsHeading,
      'City-wide simulated bed totals (5 simulated hospitals)'
    )

    const filteredZeroWithPaused = formatSimulatedCountSummary({
      filteredCount: 0,
      totalLiveCount: 4,
      pausedCount: 1,
      hasSearchQuery: true,
    })
    assert.equal(
      filteredZeroWithPaused.matchLabel,
      '0 simulated hospitals matching your search'
    )
    assert.equal(
      filteredZeroWithPaused.totalsHeading,
      'City-wide simulated bed totals (4 reporting · 1 paused, excluded)'
    )

    const unfiltered = formatSimulatedCountSummary({
      filteredCount: 5,
      totalLiveCount: 5,
      pausedCount: 0,
      hasSearchQuery: false,
    })
    assert.equal(unfiltered.matchLabel, '5 simulated hospitals')
    assert.equal(unfiltered.isFiltered, false)
    assert.equal(
      unfiltered.totalsHeading,
      'City-wide simulated bed totals (5 simulated hospitals)'
    )

    // Opening simulation with All cities selected stays idle until a city is chosen
    assert.equal(createInitialCityFeedState('').status, 'idle')
    // Single-city search for a non-matching name returns 0 matches without altering city totals
    const cityList = [HOSP_ND_LIVE]
    assert.equal(filterHospitalsByQuery(cityList, 'Nonexistent Hospital').length, 0)
    assert.equal(computeCityBedTotals(cityList).liveCount, 1)
  })
})
