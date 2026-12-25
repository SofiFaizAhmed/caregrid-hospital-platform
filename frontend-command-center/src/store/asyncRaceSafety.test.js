import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { configureStore } from '@reduxjs/toolkit'
import authReducer, { loginAndLoadProfile } from './authSlice.js'
import bedsReducer, { holdBed, loadHospitalBeds } from './bedsSlice.js'
import opdReducer, {
  issueTokenThunk,
  loadHospitalOpdQueues,
  loadQueueTokens,
  selectQueue,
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

let loginCounter = 0

function signInNurse(store, hospitalCode = 'hosp-001') {
  const requestId = `race-login-${++loginCounter}`
  store.dispatch({
    type: loginAndLoadProfile.pending.type,
    meta: { requestId, arg: { username: 'nurse_race', password: 'pw' } },
  })
  store.dispatch({
    type: loginAndLoadProfile.fulfilled.type,
    meta: { requestId, arg: { username: 'nurse_race', password: 'pw' } },
    payload: {
      accessToken: 'jwt-race-access',
      refreshToken: 'jwt-race-refresh',
      user: {
        username: 'nurse_race',
        role: 'TRIAGE_NURSE',
        hospitalCode,
      },
    },
  })
}

function makeQueueListPayload() {
  return {
    hospitalCode: 'hosp-001',
    serviceDate: '2026-12-25',
    queues: [
      { id: 'q-card', code: 'CARD-OPD', name: 'Cardiology OPD', isActive: true },
      { id: 'q-gen', code: 'GEN-OPD', name: 'General Medicine OPD', isActive: true },
    ],
  }
}

describe('OPD queue & Beds async race safety', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('ignores delayed Cardiology tokens after switching to General Medicine', async () => {
    const cardDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse(makeQueueListPayload())
      }
      if (url.includes('/opd-queues/q-card/tokens')) {
        return cardDeferred.promise
      }
      if (url.includes('/opd-queues/q-gen/tokens')) {
        return makeJsonResponse({
          tokens: [{ id: 't-gen-1', displayNumber: 'GEN-001', status: 'WAITING' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalOpdQueues('hosp-001'))
    assert.equal(store.getState().opd.selectedQueueId, 'q-card')

    // Start slow Cardiology read
    const cardPromise = store.dispatch(loadQueueTokens('q-card'))

    // Switch to General Medicine and finish loading
    store.dispatch(selectQueue('q-gen'))
    await store.dispatch(loadQueueTokens('q-gen'))
    assert.deepEqual(
      store.getState().opd.tokens.map((t) => t.displayNumber),
      ['GEN-001']
    )

    // Delayed Cardiology response arrives — must be strictly ignored
    cardDeferred.resolve(
      makeJsonResponse({
        tokens: [{ id: 't-card-1', displayNumber: 'CARD-001', status: 'WAITING' }],
      })
    )
    await cardPromise

    assert.equal(store.getState().opd.selectedQueueId, 'q-gen')
    assert.deepEqual(
      store.getState().opd.tokens.map((t) => t.displayNumber),
      ['GEN-001']
    )
  })

  it('ignores delayed General Medicine tokens after switching to Cardiology', async () => {
    const genDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse(makeQueueListPayload())
      }
      if (url.includes('/opd-queues/q-gen/tokens')) {
        return genDeferred.promise
      }
      if (url.includes('/opd-queues/q-card/tokens')) {
        return makeJsonResponse({
          tokens: [{ id: 't-card-1', displayNumber: 'CARD-001', status: 'WAITING' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalOpdQueues('hosp-001'))
    store.dispatch(selectQueue('q-gen'))

    const genPromise = store.dispatch(loadQueueTokens('q-gen'))

    store.dispatch(selectQueue('q-card'))
    await store.dispatch(loadQueueTokens('q-card'))
    assert.deepEqual(
      store.getState().opd.tokens.map((t) => t.displayNumber),
      ['CARD-001']
    )

    genDeferred.resolve(
      makeJsonResponse({
        tokens: [{ id: 't-gen-1', displayNumber: 'GEN-001', status: 'WAITING' }],
      })
    )
    await genPromise

    assert.equal(store.getState().opd.selectedQueueId, 'q-card')
    assert.deepEqual(
      store.getState().opd.tokens.map((t) => t.displayNumber),
      ['CARD-001']
    )
  })

  it('ignores delayed error from abandoned OPD queue so active queue stays healthy', async () => {
    const cardErrorDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse(makeQueueListPayload())
      }
      if (url.includes('/opd-queues/q-card/tokens')) {
        return cardErrorDeferred.promise
      }
      if (url.includes('/opd-queues/q-gen/tokens')) {
        return makeJsonResponse({
          tokens: [{ id: 't-gen-1', displayNumber: 'GEN-001', status: 'WAITING' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalOpdQueues('hosp-001'))

    const cardPromise = store.dispatch(loadQueueTokens('q-card'))
    store.dispatch(selectQueue('q-gen'))
    await store.dispatch(loadQueueTokens('q-gen'))

    // Abandoned Cardiology read fails late
    cardErrorDeferred.resolve(makeJsonResponse({ detail: 'Server timeout' }, 500))
    await cardPromise

    const opd = store.getState().opd
    assert.equal(opd.tokensStatus, 'succeeded')
    assert.equal(opd.tokensError, null)
    assert.equal(opd.isStale, false)
    assert.deepEqual(
      opd.tokens.map((t) => t.displayNumber),
      ['GEN-001']
    )
  })

  it('ignores older delayed fetchBeds read after a successful bed write (no newer read started)', async () => {
    const staleReadDeferred = createDeferred()
    let fetchBedsCalls = 0

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        fetchBedsCalls += 1
        if (fetchBedsCalls === 1) {
          return makeJsonResponse({
            hospitalCode: 'hosp-001',
            beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
            wards: [],
            pendingCheckCount: 0,
          })
        }
        return staleReadDeferred.promise
      }
      if (url.includes('/beds/bed-icu-1/hold') && options.method === 'POST') {
        return makeJsonResponse({
          id: 'bed-icu-1',
          bedNumber: 'ICU-001',
          status: 'HELD',
          version: 3,
          heldBy: 'nurse_race',
          holdExpiresAt: '2026-12-25T23:59:00Z',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalBeds('hosp-001'))
    assert.equal(store.getState().beds.hospitalData.beds[0].version, 2)

    // Start delayed read returning old AVAILABLE v2
    const staleReadPromise = store.dispatch(loadHospitalBeds('hosp-001'))

    // While read is pending, hold write succeeds returning HELD v3
    await store.dispatch(holdBed('bed-icu-1'))
    assert.equal(store.getState().beds.hospitalData.beds[0].status, 'HELD')
    assert.equal(store.getState().beds.hospitalData.beds[0].version, 3)

    // Now older delayed read resolves — MUST NOT roll back HELD v3 -> AVAILABLE v2
    staleReadDeferred.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
        wards: [],
        pendingCheckCount: 0,
      })
    )
    await staleReadPromise

    const bed = store.getState().beds.hospitalData.beds[0]
    assert.equal(bed.status, 'HELD')
    assert.equal(bed.version, 3)
  })

  it('ignores delayed error from older fetchBeds read after a successful write', async () => {
    const olderReadErrorDeferred = createDeferred()
    let fetchBedsCalls = 0

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        fetchBedsCalls += 1
        if (fetchBedsCalls === 1) {
          return makeJsonResponse({
            hospitalCode: 'hosp-001',
            beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
            wards: [],
            pendingCheckCount: 0,
          })
        }
        return olderReadErrorDeferred.promise
      }
      if (url.includes('/beds/bed-icu-1/hold') && options.method === 'POST') {
        return makeJsonResponse({
          id: 'bed-icu-1',
          bedNumber: 'ICU-001',
          status: 'HELD',
          version: 3,
          heldBy: 'nurse_race',
          holdExpiresAt: '2026-12-25T23:59:00Z',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalBeds('hosp-001'))

    const olderReadPromise = store.dispatch(loadHospitalBeds('hosp-001'))
    await store.dispatch(holdBed('bed-icu-1'))

    olderReadErrorDeferred.resolve(makeJsonResponse({ detail: 'Network hiccup' }, 500))
    await olderReadPromise

    const beds = store.getState().beds
    assert.equal(beds.error, null)
    assert.equal(beds.isStale, false)
    assert.equal(beds.hospitalData.beds[0].status, 'HELD')
    assert.equal(beds.hospitalData.beds[0].version, 3)
  })

  it('marks beds stale when a refresh fails after a prior successful load', async () => {
    let fetchBedsCalls = 0
    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        fetchBedsCalls += 1
        if (fetchBedsCalls === 1) {
          return makeJsonResponse({
            hospitalCode: 'hosp-001',
            beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
            wards: [],
            pendingCheckCount: 0,
          })
        }
        return makeJsonResponse({ detail: 'Temporary outage' }, 503)
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalBeds('hosp-001'))
    assert.equal(store.getState().beds.isStale, false)

    await store.dispatch(loadHospitalBeds('hosp-001'))
    assert.equal(store.getState().beds.isStale, true)
    assert.equal(store.getState().beds.status, 'failed')
    assert.equal(store.getState().beds.hospitalData.beds[0].bedNumber, 'ICU-001')
  })

  it('clears OPD receipt on department switch and ignores late issueToken from previous department', async () => {
    const issueCardDeferred = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse(makeQueueListPayload())
      }
      if (url.includes('/opd-queues/q-card/tokens') && options.method === 'POST') {
        return issueCardDeferred.promise
      }
      if (url.includes('/opd-queues/q-card/tokens')) {
        return makeJsonResponse({ tokens: [] })
      }
      if (url.includes('/opd-queues/q-gen/tokens')) {
        return makeJsonResponse({ tokens: [] })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalOpdQueues('hosp-001'))

    // Start issuing a token in Cardiology
    const issuePromise = store.dispatch(
      issueTokenThunk({
        queueId: 'q-card',
        patientReference: 'PAT-DEMO-CARD-1',
        priority: 'URGENT',
      })
    )

    // User switches to General Medicine while issueToken is pending
    store.dispatch(selectQueue('q-gen'))
    assert.equal(store.getState().opd.lastIssuedReceipt, null)
    assert.equal(store.getState().opd.actionFeedback, null)

    // Late Cardiology issueToken finishes — MUST NOT paint receipt or feedback onto General Medicine
    issueCardDeferred.resolve(
      makeJsonResponse({
        id: 'tok-c1',
        displayNumber: 'CARD-009',
        trackingCode: 'CG-TEST-CARD',
        priority: 'URGENT',
        status: 'WAITING',
      }, 201)
    )
    await issuePromise

    assert.equal(store.getState().opd.selectedQueueId, 'q-gen')
    assert.equal(store.getState().opd.lastIssuedReceipt, null)
    assert.equal(store.getState().opd.actionFeedback, null)
  })
})
