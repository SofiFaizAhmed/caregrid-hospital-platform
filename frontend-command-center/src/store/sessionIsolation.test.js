import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { configureStore } from '@reduxjs/toolkit'
import authReducer, {
  expireSession,
  lockSession,
  loginAndLoadProfile,
  logout,
} from './authSlice.js'
import bedsReducer, { holdBed, loadHospitalBeds } from './bedsSlice.js'
import opdReducer, {
  loadHospitalOpdQueues,
  loadQueueTokens,
} from './opdSlice.js'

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

let signInSeq = 0

function signIn(
  store,
  { accessToken, refreshToken, username, role, hospitalCode, savedCity = null }
) {
  const requestId = `test-signin-${++signInSeq}`
  store.dispatch({
    type: loginAndLoadProfile.pending.type,
    meta: { requestId, arg: { username, password: 'pw' } },
  })
  store.dispatch({
    type: loginAndLoadProfile.fulfilled.type,
    meta: { requestId, arg: { username, password: 'pw' } },
    payload: {
      accessToken,
      refreshToken,
      user: { username, role, hospitalCode, savedCity },
    },
  })
}

describe('Redux session-epoch isolation', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('prevents delayed Hospital A bed response from overwriting Hospital B after idle lock', async () => {
    const hospADeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return hospADeferred.promise
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    // Hospital A signs in and starts loadHospitalBeds (kept pending)
    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospALoadPromise = store.dispatch(loadHospitalBeds('hosp-001'))

    // Hospital A locks due to inactivity
    store.dispatch(lockSession())

    // Hospital B signs in and completes loadHospitalBeds
    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    await store.dispatch(loadHospitalBeds('hosp-002'))
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')

    // Hospital A's delayed response finally arrives
    hospADeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'OCCUPIED' }],
      })
    )
    await hospALoadPromise

    // Hospital B's beds must remain intact
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
  })

  it('prevents delayed Hospital A OPD queue and token responses from overwriting Hospital B after logout', async () => {
    const hospAQueuesDeferred = createDeferred()
    const hospATokensDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return hospAQueuesDeferred.promise
      }
      if (url.includes('/opd-queues/q-a1/tokens')) {
        return hospATokensDeferred.promise
      }
      if (url.includes('/hospitals/hosp-002/opd-queues')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          serviceDate: '2026-12-20',
          queues: [{ id: 'q-b1', code: 'GEN-OPD', name: 'General OPD B' }],
        })
      }
      if (url.includes('/opd-queues/q-b1/tokens')) {
        return makeJsonResponse({
          tokens: [{ id: 't-b1', displayNumber: 'GEN-201', status: 'WAITING' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospAQueuesPromise = store.dispatch(loadHospitalOpdQueues('hosp-001'))
    const hospATokensPromise = store.dispatch(loadQueueTokens('q-a1'))

    store.dispatch(logout())

    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    await store.dispatch(loadHospitalOpdQueues('hosp-002'))
    await store.dispatch(loadQueueTokens('q-b1'))

    assert.equal(store.getState().opd.hospitalCode, 'hosp-002')
    assert.equal(store.getState().opd.queues[0]?.id, 'q-b1')
    assert.equal(store.getState().opd.tokens[0]?.displayNumber, 'GEN-201')

    // Hospital A's delayed OPD responses arrive after Hospital B loaded
    hospAQueuesDeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        serviceDate: '2026-12-20',
        queues: [{ id: 'q-a1', code: 'GEN-OPD', name: 'General OPD A' }],
      })
    )
    hospATokensDeferred.resolve(
      makeJsonResponse({
        tokens: [{ id: 't-a1', displayNumber: 'GEN-101', status: 'CALLED' }],
      })
    )
    await Promise.all([hospAQueuesPromise, hospATokensPromise])

    assert.equal(store.getState().opd.hospitalCode, 'hosp-002')
    assert.equal(store.getState().opd.selectedQueueId, 'q-b1')
    assert.equal(store.getState().opd.queues[0]?.id, 'q-b1')
    assert.equal(store.getState().opd.tokens[0]?.displayNumber, 'GEN-201')
  })

  it('prevents delayed Hospital A resolve and reject from corrupting Hospital B after expireSession', async () => {
    const hospABedsDeferred = createDeferred()
    const hospAHoldDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return hospABedsDeferred.promise
      }
      if (url.includes('/beds/bed-a1/hold')) {
        return hospAHoldDeferred.promise
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospABedsPromise = store.dispatch(loadHospitalBeds('hosp-001'))
    const hospAHoldPromise = store.dispatch(holdBed('bed-a1'))

    store.dispatch(expireSession('Session A expired'))

    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    await store.dispatch(loadHospitalBeds('hosp-002'))

    hospABedsDeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'OCCUPIED' }],
      })
    )
    hospAHoldDeferred.resolve(
      makeJsonResponse({ detail: 'Hospital A server error' }, 500)
    )
    await Promise.all([hospABedsPromise, hospAHoldPromise])

    const bedsState = store.getState().beds
    assert.equal(bedsState.hospitalData?.hospitalCode, 'hosp-002')
    assert.equal(bedsState.status, 'succeeded')
    assert.equal(bedsState.error, null)
    assert.equal(bedsState.actionFeedback, null)
    assert.equal(bedsState.holdingBedId, null)
  })

  it('ignores delayed Hospital A token refresh resolution after lock and account switch', async () => {
    const hospARefreshDeferred = createDeferred()
    const hospARefreshStarted = createDeferred()
    let hospABedsFetchCount = 0

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        hospABedsFetchCount += 1
        if (options.headers?.Authorization === 'Bearer token-a') {
          return makeJsonResponse({ detail: 'Token expired' }, 401)
        }
        return makeJsonResponse({
          hospitalCode: 'hosp-001',
          beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'OCCUPIED' }],
        })
      }
      if (url.includes('/auth/refresh')) {
        hospARefreshStarted.resolve()
        return hospARefreshDeferred.promise
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospAPromise = store.dispatch(loadHospitalBeds('hosp-001'))

    // Deterministically wait until /auth/refresh has started and paused on deferred
    await hospARefreshStarted.promise

    store.dispatch(lockSession())

    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    await store.dispatch(loadHospitalBeds('hosp-002'))

    // Delayed Hospital A refresh succeeds with stale tokens
    hospARefreshDeferred.resolve(
      makeJsonResponse({
        access: 'stale-refreshed-a',
        refresh: 'stale-refresh-a',
      })
    )
    await hospAPromise

    const authState = store.getState().auth
    assert.equal(authState.status, 'authenticated')
    assert.equal(authState.accessToken, 'token-b')
    assert.equal(authState.refreshToken, 'refresh-b')
    assert.equal(authState.user?.hospitalCode, 'hosp-002')
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
    assert.equal(hospABedsFetchCount, 1)
  })

  it('ignores delayed Hospital A token refresh 401 failure after logout and account switch', async () => {
    const hospARefreshDeferred = createDeferred()
    const hospARefreshStarted = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        if (options.headers?.Authorization === 'Bearer token-a') {
          return makeJsonResponse({ detail: 'Token expired' }, 401)
        }
        return makeJsonResponse({ hospitalCode: 'hosp-001', beds: [] })
      }
      if (url.includes('/auth/refresh')) {
        hospARefreshStarted.resolve()
        return hospARefreshDeferred.promise
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospAPromise = store.dispatch(loadHospitalBeds('hosp-001'))

    await hospARefreshStarted.promise

    store.dispatch(logout())

    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    await store.dispatch(loadHospitalBeds('hosp-002'))

    // Delayed Hospital A refresh fails with 401
    hospARefreshDeferred.resolve(
      makeJsonResponse({ detail: 'Refresh token invalid' }, 401)
    )
    await hospAPromise

    const authState = store.getState().auth
    assert.equal(authState.status, 'authenticated')
    assert.equal(authState.accessToken, 'token-b')
    assert.equal(authState.user?.hospitalCode, 'hosp-002')
    assert.equal(authState.error, null)
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
  })

  it('keeps Hospital B refresh isolated when Hospital A refresh is still pending', async () => {
    const hospARefreshDeferred = createDeferred()
    const hospARefreshStarted = createDeferred()
    const hospBRefreshDeferred = createDeferred()
    const hospBRefreshStarted = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return makeJsonResponse({ detail: 'Token expired' }, 401)
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        if (options.headers?.Authorization === 'Bearer token-b') {
          return makeJsonResponse({ detail: 'Token expired' }, 401)
        }
        if (options.headers?.Authorization === 'Bearer fresh-token-b') {
          return makeJsonResponse({
            hospitalCode: 'hosp-002',
            beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
          })
        }
        return makeJsonResponse({ detail: 'Unexpected auth header' }, 401)
      }
      if (url.includes('/auth/refresh')) {
        const parsed = JSON.parse(options.body || '{}')
        if (parsed.refresh === 'refresh-a') {
          hospARefreshStarted.resolve()
          return hospARefreshDeferred.promise
        }
        if (parsed.refresh === 'refresh-b') {
          hospBRefreshStarted.resolve()
          return hospBRefreshDeferred.promise
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospAPromise = store.dispatch(loadHospitalBeds('hosp-001'))
    await hospARefreshStarted.promise

    store.dispatch(lockSession())

    signIn(store, {
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      username: 'nurse_hosp002',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-002',
    })
    const hospBPromise = store.dispatch(loadHospitalBeds('hosp-002'))
    await hospBRefreshStarted.promise

    // Hospital A refresh fails first while Hospital B's refresh is still in flight
    hospARefreshDeferred.resolve(
      makeJsonResponse({ detail: 'Refresh token invalid' }, 401)
    )
    await hospAPromise

    // Now Hospital B's own refresh succeeds
    hospBRefreshDeferred.resolve(
      makeJsonResponse({
        access: 'fresh-token-b',
        refresh: 'fresh-refresh-b',
      })
    )
    await hospBPromise

    const authState = store.getState().auth
    assert.equal(authState.status, 'authenticated')
    assert.equal(authState.accessToken, 'fresh-token-b')
    assert.equal(authState.refreshToken, 'fresh-refresh-b')
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
  })

  it('discards delayed Hospital A bed response arriving after logout with no new login', async () => {
    const hospADeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return hospADeferred.promise
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const hospAPromise = store.dispatch(loadHospitalBeds('hosp-001'))

    store.dispatch(logout())
    assert.equal(store.getState().beds.hospitalData, null)

    hospADeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'OCCUPIED' }],
      })
    )
    await hospAPromise

    assert.equal(store.getState().auth.user, null)
    assert.equal(store.getState().beds.hospitalData, null)
    assert.equal(store.getState().beds.status, 'idle')
  })

  it('clears auth (including savedCity), beds, and opd on logout for both PUBLIC_USER and staff', async () => {
    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-001',
          beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'AVAILABLE' }],
        })
      }
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-001',
          serviceDate: '2026-12-22',
          queues: [{ id: 'q-1', code: 'GEN-OPD', name: 'General OPD' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    // PUBLIC_USER signs in and logs out -> savedCity and user cleared.
    signIn(store, {
      accessToken: 'token-pub',
      refreshToken: 'refresh-pub',
      username: 'citizen_demo',
      role: 'PUBLIC_USER',
      hospitalCode: null,
      savedCity: 'New Delhi',
    })
    assert.equal(store.getState().auth.user?.savedCity, 'New Delhi')

    store.dispatch(logout())
    assert.equal(store.getState().auth.user, null)
    assert.equal(store.getState().auth.accessToken, null)
    assert.equal(store.getState().auth.refreshToken, null)
    assert.equal(store.getState().beds.hospitalData, null)
    assert.deepEqual(store.getState().opd.queues, [])

    // TRIAGE_NURSE signs in, loads beds + OPD, logs out -> all 3 slices cleared.
    signIn(store, {
      accessToken: 'token-nurse',
      refreshToken: 'refresh-nurse',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    await store.dispatch(loadHospitalBeds('hosp-001'))
    await store.dispatch(loadHospitalOpdQueues('hosp-001'))
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-001')
    assert.equal(store.getState().opd.queues.length, 1)

    store.dispatch(logout())
    assert.equal(store.getState().auth.user, null)
    assert.equal(store.getState().beds.hospitalData, null)
    assert.deepEqual(store.getState().opd.queues, [])
  })

  it('prevents delayed TRIAGE_NURSE bed/OPD responses from leaking into a subsequent PUBLIC_USER session', async () => {
    const nurseBedsDeferred = createDeferred()
    const nurseOpdDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        return nurseBedsDeferred.promise
      }
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return nurseOpdDeferred.promise
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    signIn(store, {
      accessToken: 'token-nurse',
      refreshToken: 'refresh-nurse',
      username: 'nurse_hosp001',
      role: 'TRIAGE_NURSE',
      hospitalCode: 'hosp-001',
    })
    const bedsPromise = store.dispatch(loadHospitalBeds('hosp-001'))
    const opdPromise = store.dispatch(loadHospitalOpdQueues('hosp-001'))

    store.dispatch(logout())

    // PUBLIC_USER signs in on the same shared browser before staff responses arrive.
    signIn(store, {
      accessToken: 'token-pub',
      refreshToken: 'refresh-pub',
      username: 'citizen_demo',
      role: 'PUBLIC_USER',
      hospitalCode: null,
      savedCity: 'Jaipur',
    })

    nurseBedsDeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        beds: [{ id: 'b1', bedNumber: 'ICU-101', status: 'OCCUPIED' }],
      })
    )
    nurseOpdDeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        serviceDate: '2026-12-22',
        queues: [{ id: 'q-1', code: 'GEN-OPD', name: 'General OPD' }],
      })
    )
    await Promise.all([bedsPromise, opdPromise])

    assert.equal(store.getState().auth.user?.role, 'PUBLIC_USER')
    assert.equal(store.getState().auth.user?.savedCity, 'Jaipur')
    assert.equal(store.getState().beds.hospitalData, null)
    assert.deepEqual(store.getState().opd.queues, [])
  })
})
