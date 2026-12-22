import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { configureStore } from '@reduxjs/toolkit'
import authReducer, { loginAndLoadProfile, logout } from './authSlice.js'
import bedsReducer, {
  loadCityOverview,
  selectCityOverviewCity,
} from './bedsSlice.js'
import opdReducer from './opdSlice.js'
import { computeCityBedTotals } from '../utils/cityHospitalFeed.js'

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function createTestStore() {
  return configureStore({
    reducer: {
      auth: authReducer,
      beds: bedsReducer,
      opd: opdReducer,
    },
  })
}

let reqSeq = 0
function signInCityAuthority(store) {
  const requestId = `city-auth-${++reqSeq}`
  store.dispatch({
    type: loginAndLoadProfile.pending.type,
    meta: { requestId, arg: { username: 'city_admin', password: 'pw' } },
  })
  store.dispatch({
    type: loginAndLoadProfile.fulfilled.type,
    meta: { requestId, arg: { username: 'city_admin', password: 'pw' } },
    payload: {
      accessToken: 'token-city',
      refreshToken: 'refresh-city',
      user: { username: 'city_admin', role: 'CITY_AUTHORITY', hospitalCode: null },
    },
  })
}

describe('CITY_AUTHORITY city-overview scoping & isolation', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('sends zero /city-availability requests for blank or whitespace cities', async () => {
    const calledUrls = []
    globalThis.fetch = async (url) => {
      calledUrls.push(String(url))
      return makeJsonResponse({ updatedAt: '2026-12-22T16:00:00Z', hospitals: [] })
    }

    const store = createTestStore()
    signInCityAuthority(store)

    store.dispatch(selectCityOverviewCity(''))
    await store.dispatch(loadCityOverview(''))
    store.dispatch(selectCityOverviewCity('   '))
    await store.dispatch(loadCityOverview('   '))

    assert.equal(
      calledUrls.some((url) => url.includes('/city-availability')),
      false
    )
    assert.equal(store.getState().beds.cityOverviewSelectedCity, '')
    assert.equal(store.getState().beds.cityOverviewStatus, 'idle')
  })

  it('scopes New Delhi and Pune requests with ?city= and never mixes totals (even without per-hospital city field)', async () => {
    const calledUrls = []
    globalThis.fetch = async (url) => {
      const urlStr = String(url)
      calledUrls.push(urlStr)
      if (urlStr.endsWith('?city=New%20Delhi')) {
        return makeJsonResponse({
          updatedAt: '2026-12-22T16:00:00Z',
          hospitals: [
            {
              id: 'nd-1',
              name: 'Delhi General',
              area: 'Central',
              status: 'NORMAL',
              publicStatusPaused: false,
              beds: {
                icu: { available: 3, total: 10 },
                hdu: { available: 2, total: 5 },
                general: { available: 10, total: 20 },
              },
            },
          ],
        })
      }
      if (urlStr.endsWith('?city=Pune')) {
        return makeJsonResponse({
          updatedAt: '2026-12-22T16:01:00Z',
          hospitals: [
            {
              id: 'pn-1',
              name: 'Pune Care',
              area: 'West',
              status: 'NORMAL',
              publicStatusPaused: false,
              beds: {
                icu: { available: 5, total: 10 },
                hdu: { available: 1, total: 4 },
                general: { available: 8, total: 16 },
              },
            },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${urlStr}`)
    }

    const store = createTestStore()
    signInCityAuthority(store)

    // New Delhi -> 3/10 ICU
    store.dispatch(selectCityOverviewCity('New Delhi'))
    await store.dispatch(loadCityOverview('New Delhi'))
    assert.equal(store.getState().beds.cityOverviewSelectedCity, 'New Delhi')
    assert.deepEqual(
      computeCityBedTotals(store.getState().beds.cityOverviewHospitals).icu,
      { available: 3, total: 10 }
    )

    // Switch to Pune -> clears old data immediately, loads 5/10 ICU (never 8/20)
    store.dispatch(selectCityOverviewCity('Pune'))
    assert.deepEqual(store.getState().beds.cityOverviewHospitals, [])
    await store.dispatch(loadCityOverview('Pune'))
    assert.equal(store.getState().beds.cityOverviewSelectedCity, 'Pune')
    assert.deepEqual(
      computeCityBedTotals(store.getState().beds.cityOverviewHospitals).icu,
      { available: 5, total: 10 }
    )

    // Refresh keeps ?city=Pune filter
    await store.dispatch(
      loadCityOverview(store.getState().beds.cityOverviewSelectedCity)
    )
    assert.equal(calledUrls.length, 3)
    assert.match(calledUrls[0], /\?city=New%20Delhi$/)
    assert.match(calledUrls[1], /\?city=Pune$/)
    assert.match(calledUrls[2], /\?city=Pune$/)
  })

  it('clears immediately and ignores delayed A1 and B responses during rapid A -> B -> A switching', async () => {
    const ndFirst = createDeferred()
    const puneSecond = createDeferred()
    const ndThird = createDeferred()
    let ndCalls = 0

    globalThis.fetch = async (url) => {
      const urlStr = String(url)
      if (urlStr.endsWith('?city=New%20Delhi')) {
        ndCalls += 1
        return ndCalls === 1 ? ndFirst.promise : ndThird.promise
      }
      if (urlStr.endsWith('?city=Pune')) {
        return puneSecond.promise
      }
      throw new Error(`Unexpected URL: ${urlStr}`)
    }

    const store = createTestStore()
    signInCityAuthority(store)

    // A (1)
    store.dispatch(selectCityOverviewCity('New Delhi'))
    const p1 = store.dispatch(loadCityOverview('New Delhi'))

    // B (2)
    store.dispatch(selectCityOverviewCity('Pune'))
    assert.deepEqual(store.getState().beds.cityOverviewHospitals, [])
    const p2 = store.dispatch(loadCityOverview('Pune'))

    // A (3)
    store.dispatch(selectCityOverviewCity('New Delhi'))
    assert.deepEqual(store.getState().beds.cityOverviewHospitals, [])
    const p3 = store.dispatch(loadCityOverview('New Delhi'))

    // Resolve latest A (3) first
    ndThird.resolve(
      makeJsonResponse({
        updatedAt: '2026-12-22T16:10:00Z',
        hospitals: [
          { id: 'nd-fresh', name: 'Fresh Delhi', area: 'Central', status: 'NORMAL', publicStatusPaused: false, beds: { icu: { available: 7, total: 10 }, hdu: { available: 0, total: 0 }, general: { available: 0, total: 0 } } },
        ],
      })
    )
    await p3
    assert.equal(store.getState().beds.cityOverviewHospitals[0]?.id, 'nd-fresh')

    // Now delayed A (1) resolves late — must NOT overwrite A (3)!
    ndFirst.resolve(
      makeJsonResponse({
        updatedAt: '2026-12-22T16:00:00Z',
        hospitals: [
          { id: 'nd-stale', name: 'Stale Delhi', area: 'Central', status: 'NORMAL', publicStatusPaused: false, beds: { icu: { available: 1, total: 10 }, hdu: { available: 0, total: 0 }, general: { available: 0, total: 0 } } },
        ],
      })
    )
    await p1
    assert.equal(store.getState().beds.cityOverviewHospitals[0]?.id, 'nd-fresh')
    assert.equal(store.getState().beds.cityOverviewUpdatedAt, '2026-12-22T16:10:00Z')

    // Now delayed B (2) fails late — must NOT overwrite A (3) or set error!
    puneSecond.resolve(makeJsonResponse({ detail: 'Pune API timeout' }, 500))
    await p2
    assert.equal(store.getState().beds.cityOverviewStatus, 'loaded')
    assert.equal(store.getState().beds.cityOverviewError, null)
    assert.equal(store.getState().beds.cityOverviewHospitals[0]?.id, 'nd-fresh')
  })

  it('discards pending loadCityOverview response arriving after logout', async () => {
    const deferred = createDeferred()
    globalThis.fetch = async () => deferred.promise

    const store = createTestStore()
    signInCityAuthority(store)

    store.dispatch(selectCityOverviewCity('Pune'))
    const pending = store.dispatch(loadCityOverview('Pune'))

    store.dispatch(logout())
    assert.equal(store.getState().beds.cityOverviewSelectedCity, '')
    assert.deepEqual(store.getState().beds.cityOverviewHospitals, [])

    deferred.resolve(
      makeJsonResponse({
        updatedAt: '2026-12-22T16:20:00Z',
        hospitals: [
          { id: 'pn-late', name: 'Late Pune', area: 'West', status: 'NORMAL', publicStatusPaused: false, beds: { icu: { available: 2, total: 4 }, hdu: { available: 0, total: 0 }, general: { available: 0, total: 0 } } },
        ],
      })
    )
    await pending

    assert.equal(store.getState().beds.cityOverviewSelectedCity, '')
    assert.deepEqual(store.getState().beds.cityOverviewHospitals, [])
    assert.equal(store.getState().beds.cityOverviewStatus, 'idle')
  })
})
