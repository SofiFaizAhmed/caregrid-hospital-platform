import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { configureStore } from '@reduxjs/toolkit'
import authReducer, { loginAndLoadProfile, logout } from './authSlice.js'
import bedsReducer, {
  admitPatientThunk,
  dischargeBedThunk,
  holdBed,
  loadHospitalBeds,
  markBedReadyThunk,
  markBedsMutated,
  releaseBedHoldThunk,
  togglePublicVisibilityThunk,
} from './bedsSlice.js'
import opdReducer, {
  issueTokenThunk,
  loadHospitalOpdQueues,
  loadQueueTokens,
  markOpdMutated,
  selectQueue,
} from './opdSlice.js'
import { shouldRunQuietRefresh } from '../utils/quietRefresh.js'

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
            updatedAt: '2026-12-25T15:00:00Z',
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
          updatedAt: '2026-12-25T23:44:00Z',
          holdExpiresAt: '2026-12-25T23:59:00Z',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    signInNurse(store)
    await store.dispatch(loadHospitalBeds('hosp-001'))
    assert.equal(store.getState().beds.hospitalData.beds[0].version, 2)

    const checked = store.getState().beds.lastCheckedAt
    assert.equal(store.getState().beds.lastServerUpdatedAt, '2026-12-25T15:00:00Z')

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
    assert.equal(bed.updatedAt, '2026-12-25T23:44:00Z')
    assert.equal(store.getState().beds.lastServerUpdatedAt, bed.updatedAt)
    assert.equal(store.getState().beds.lastCheckedAt, checked)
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

  it('ends orphaned manual loadHospitalBeds flags after holdBed so quiet refresh and manual refresh recover', async () => {
    const delayedManualRead = createDeferred()
    let bedsCall = 0

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        bedsCall += 1
        if (bedsCall === 1) {
          return makeJsonResponse({
            hospitalCode: 'hosp-001',
            publicStatusPaused: false,
            beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
            wards: [],
            pendingCheckCount: 0,
          })
        }
        if (bedsCall === 2) {
          return delayedManualRead.promise
        }
        return makeJsonResponse({
          hospitalCode: 'hosp-001',
          publicStatusPaused: true,
          publicPauseReason: 'Scheduled audit',
          beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 4 }],
          wards: [],
          pendingCheckCount: 0,
        })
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

    // Start delayed manual read, then holdBed succeeds before read returns
    const manualPromise = store.dispatch(loadHospitalBeds('hosp-001'))
    assert.equal(store.getState().beds.status, 'loading')

    await store.dispatch(holdBed('bed-icu-1'))
    assert.equal(store.getState().beds.hospitalData.beds[0].status, 'HELD')
    assert.equal(store.getState().beds.hospitalData.beds[0].version, 3)

    // Older manual read resolves and is ignored — loading/quiet flags must NOT stay stuck
    delayedManualRead.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        publicStatusPaused: false,
        beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
        wards: [],
        pendingCheckCount: 0,
      })
    )
    await manualPromise

    const mid = store.getState().beds
    assert.notEqual(mid.status, 'loading')
    assert.equal(mid.isQuietRefreshing, false)
    assert.equal(
      shouldRunQuietRefresh({
        isAuthenticated: true,
        isVisible: true,
        activeTab: 'beds',
        targetTab: 'beds',
        hasScope: true,
        isInFlight: mid.status === 'loading' || mid.isQuietRefreshing,
      }),
      true
    )

    // Subsequent authoritative refresh picks up another session's release + paused feed
    await store.dispatch(loadHospitalBeds('hosp-001'))
    const after = store.getState().beds
    assert.equal(after.hospitalData.beds[0].status, 'AVAILABLE')
    assert.equal(after.hospitalData.beds[0].version, 4)
    assert.equal(after.hospitalData.publicStatusPaused, true)
  })

  it('ends orphaned quiet loadHospitalBeds flags after holdBed so 15s polling resumes', async () => {
    const delayedQuietRead = createDeferred()
    let bedsCall = 0

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/hospitals/hosp-001/beds')) {
        bedsCall += 1
        if (bedsCall === 1) {
          return makeJsonResponse({
            hospitalCode: 'hosp-001',
            publicStatusPaused: false,
            beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
            wards: [],
            pendingCheckCount: 0,
          })
        }
        if (bedsCall === 2) {
          return delayedQuietRead.promise
        }
        return makeJsonResponse({
          hospitalCode: 'hosp-001',
          publicStatusPaused: true,
          beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 4 }],
          wards: [],
          pendingCheckCount: 0,
        })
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

    const quietPromise = store.dispatch(
      loadHospitalBeds({ hospitalCode: 'hosp-001', quiet: true })
    )
    assert.equal(store.getState().beds.isQuietRefreshing, true)

    await store.dispatch(holdBed('bed-icu-1'))

    delayedQuietRead.resolve(
      makeJsonResponse({
        hospitalCode: 'hosp-001',
        publicStatusPaused: false,
        beds: [{ id: 'bed-icu-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE', version: 2 }],
        wards: [],
        pendingCheckCount: 0,
      })
    )
    await quietPromise

    const mid = store.getState().beds
    assert.equal(mid.isQuietRefreshing, false)
    assert.equal(
      shouldRunQuietRefresh({
        isAuthenticated: true,
        isVisible: true,
        activeTab: 'beds',
        targetTab: 'beds',
        hasScope: true,
        isInFlight: mid.status === 'loading' || mid.isQuietRefreshing,
      }),
      true
    )

    // Next quiet refresh delivers another session's release and paused public feed
    await store.dispatch(loadHospitalBeds({ hospitalCode: 'hosp-001', quiet: true }))
    const after = store.getState().beds
    assert.equal(after.hospitalData.beds[0].status, 'AVAILABLE')
    assert.equal(after.hospitalData.beds[0].version, 4)
    assert.equal(after.hospitalData.publicStatusPaused, true)
  })

  it('never strands loading/quiet flags or clears isStale across all bed write actions and late errors', async () => {
    const actions = [
      {
        name: 'holdBed',
        run: (store) => store.dispatch(holdBed('bed-1')),
      },
      {
        name: 'admitPatientThunk',
        run: (store) =>
          store.dispatch(
            admitPatientThunk({
              bedId: 'bed-1',
              patientReference: 'PAT-DEMO-1',
              idempotencyKey: 'idem-race-1',
            })
          ),
      },
      {
        name: 'releaseBedHoldThunk',
        run: (store) => store.dispatch(releaseBedHoldThunk('bed-1')),
      },
      {
        name: 'dischargeBedThunk',
        run: (store) =>
          store.dispatch(
            dischargeBedThunk({
              bedId: 'bed-1',
              expectedBedVersion: 4,
              admissionId: 'adm-1',
            })
          ),
      },
      {
        name: 'markBedReadyThunk',
        run: (store) =>
          store.dispatch(
            markBedReadyThunk({
              bedId: 'bed-1',
              cleaningConfirmed: true,
              staffAndEquipmentReady: true,
            })
          ),
      },
      {
        name: 'togglePublicVisibilityThunk',
        run: (store) =>
          store.dispatch(
            togglePublicVisibilityThunk({
              hospitalCode: 'hosp-001',
              paused: true,
              reason: 'Demo pause',
            })
          ),
      },
      {
        name: 'markBedsMutated',
        run: async (store) => {
          store.dispatch(markBedsMutated())
        },
      },
    ]

    for (const entry of actions) {
      const staleErrDeferred = createDeferred()
      let bedsCall = 0

      globalThis.fetch = async (url, options = {}) => {
        if (url.includes('/hospitals/hosp-001/beds')) {
          bedsCall += 1
          if (bedsCall === 1) {
            return makeJsonResponse({
              hospitalCode: 'hosp-001',
              beds: [{ id: 'bed-1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU', status: 'AVAILABLE', version: 2 }],
              wards: [],
              pendingCheckCount: 0,
            })
          }
          if (bedsCall === 2) {
            return makeJsonResponse({ detail: 'Transient outage' }, 503)
          }
          return staleErrDeferred.promise
        }
        if (url.includes('/beds/bed-1/hold') && options.method === 'POST') {
          return makeJsonResponse({ id: 'bed-1', bedNumber: 'ICU-001', status: 'HELD', version: 3 })
        }
        if (url.includes('/admissions') && options.method === 'POST') {
          return makeJsonResponse({ id: 'adm-1', bedId: 'bed-1', bedNumber: 'ICU-001', patientReference: 'PAT-DEMO-1', bedVersion: 4 }, 201)
        }
        if (url.includes('/beds/bed-1/release-hold') && options.method === 'POST') {
          return makeJsonResponse({ id: 'bed-1', bedNumber: 'ICU-001', status: 'AVAILABLE', version: 5 })
        }
        if (url.includes('/beds/bed-1/discharge') && options.method === 'POST') {
          return makeJsonResponse({ id: 'bed-1', bedNumber: 'ICU-001', status: 'CLEANING', version: 6, dischargedAdmissionIds: ['adm-1'] })
        }
        if (url.includes('/beds/bed-1/mark-ready') && options.method === 'POST') {
          return makeJsonResponse({ id: 'bed-1', bedNumber: 'ICU-001', status: 'AVAILABLE', version: 7 })
        }
        if (url.includes('/public-visibility')) {
          return makeJsonResponse({ hospitalCode: 'hosp-001', publicStatusPaused: true, publicPauseReason: 'Demo pause' })
        }
        throw new Error(`Unexpected fetch URL (${entry.name}): ${url}`)
      }

      const store = createTestStore()
      signInNurse(store)
      await store.dispatch(loadHospitalBeds('hosp-001'))
      // Force isStale = true with a failed refresh
      await store.dispatch(loadHospitalBeds('hosp-001'))
      assert.equal(store.getState().beds.isStale, true, `${entry.name}: precondition isStale`)

      // Start an in-flight manual/quiet read while already stale
      const lateReadPromise = store.dispatch(loadHospitalBeds('hosp-001'))
      assert.equal(store.getState().beds.status, 'loading', `${entry.name}: loading started`)

      await entry.run(store)

      staleErrDeferred.resolve(makeJsonResponse({ detail: 'Late error' }, 500))
      await lateReadPromise

      const beds = store.getState().beds
      assert.notEqual(beds.status, 'loading', `${entry.name}: status must not stay loading`)
      assert.equal(beds.isQuietRefreshing, false, `${entry.name}: isQuietRefreshing must be false`)
      assert.equal(beds.isStale, true, `${entry.name}: stale flag must NOT clear without a real successful read`)
    }
  })

  it('clears orphaned OPD quiet-refresh flags on selectQueue, markOpdMutated, and logout', async () => {
    const delayedCardTokens = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/hospitals/hosp-001/opd-queues')) {
        return makeJsonResponse(makeQueueListPayload())
      }
      if (url.includes('/opd-queues/q-card/tokens')) {
        if (delayedCardTokens.used) {
          return delayedCardTokens.promise
        }
        delayedCardTokens.used = true
        return makeJsonResponse({
          tokens: [{ id: 't-card-1', displayNumber: 'CARD-001', status: 'WAITING' }],
        })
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
    await store.dispatch(loadQueueTokens('q-card'))

    // Start quiet token refresh for Cardiology, then switch to General Medicine
    const quietCardPromise = store.dispatch(
      loadQueueTokens({ queueId: 'q-card', quiet: true })
    )
    assert.equal(store.getState().opd.isQuietRefreshingTokens, true)

    store.dispatch(selectQueue('q-gen'))
    assert.equal(
      store.getState().opd.isQuietRefreshingTokens,
      false,
      'selectQueue must clear isQuietRefreshingTokens'
    )

    delayedCardTokens.resolve(
      makeJsonResponse({
        tokens: [{ id: 't-card-old', displayNumber: 'CARD-OLD', status: 'WAITING' }],
      })
    )
    await quietCardPromise
    assert.equal(store.getState().opd.isQuietRefreshingTokens, false)

    // Load Gen tokens, start quiet refresh, then markOpdMutated directly
    const delayedGenQuiet = createDeferred()
    globalThis.fetch = async (url) => {
      if (url.includes('/opd-queues/q-gen/tokens')) {
        return delayedGenQuiet.promise
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }
    store.dispatch(loadQueueTokens('q-gen'))
    assert.equal(store.getState().opd.tokensStatus, 'loading')
    store.dispatch(markOpdMutated())
    assert.notEqual(
      store.getState().opd.tokensStatus,
      'loading',
      'markOpdMutated must end orphaned tokensStatus loading'
    )
    assert.equal(store.getState().opd.isQuietRefreshingTokens, false)

    delayedGenQuiet.resolve(makeJsonResponse({ tokens: [] }))

    // Session switch / logout resets all flags cleanly
    store.dispatch(logout())
    assert.equal(store.getState().beds.status, 'idle')
    assert.equal(store.getState().beds.isQuietRefreshing, false)
    assert.equal(store.getState().opd.isQuietRefreshingQueues, false)
    assert.equal(store.getState().opd.isQuietRefreshingTokens, false)
  })
})
