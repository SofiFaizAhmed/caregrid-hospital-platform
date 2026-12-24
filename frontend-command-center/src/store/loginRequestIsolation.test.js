import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { configureStore } from '@reduxjs/toolkit'
import authReducer, {
  cancelPendingLogin,
  expireSession,
  lockSession,
  loginAndLoadProfile,
  logout,
} from './authSlice.js'
import bedsReducer, { loadHospitalBeds } from './bedsSlice.js'
import opdReducer, { loadHospitalOpdQueues } from './opdSlice.js'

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

describe('authSlice login requestId isolation', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('ignores delayed Login A fulfillment after Login B succeeds (and keeps Login B beds/OPD intact)', async () => {
    const loginADeferred = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/auth/login')) {
        const body = JSON.parse(options.body || '{}')
        if (body.username === 'user_a') {
          return loginADeferred.promise
        }
        return makeJsonResponse({
          access: 'access-b',
          refresh: 'refresh-b',
        })
      }
      if (url.includes('/auth/me')) {
        if (options.headers?.Authorization === 'Bearer access-a') {
          return makeJsonResponse({
            username: 'user_a',
            role: 'PUBLIC_USER',
            hospitalCode: null,
            savedCity: 'Old City',
          })
        }
        return makeJsonResponse({
          username: 'nurse_b',
          role: 'TRIAGE_NURSE',
          hospitalCode: 'hosp-002',
        })
      }
      if (url.includes('/hospitals/hosp-002/beds')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          beds: [{ id: 'b2', bedNumber: 'ICU-201', status: 'AVAILABLE' }],
        })
      }
      if (url.includes('/hospitals/hosp-002/opd-queues')) {
        return makeJsonResponse({
          hospitalCode: 'hosp-002',
          serviceDate: '2026-12-22',
          queues: [{ id: 'q2', code: 'GEN-OPD', name: 'General OPD' }],
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    // Login A starts and stays pending
    const loginAPromise = store.dispatch(
      loginAndLoadProfile({ username: 'user_a', password: 'pw-a' })
    )

    // Login B starts and completes, then loads beds & OPD
    await store.dispatch(
      loginAndLoadProfile({ username: 'nurse_b', password: 'pw-b' })
    )
    await store.dispatch(loadHospitalBeds('hosp-002'))
    await store.dispatch(loadHospitalOpdQueues('hosp-002'))

    assert.equal(store.getState().auth.user?.username, 'nurse_b')
    assert.equal(store.getState().auth.accessToken, 'access-b')
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
    assert.equal(store.getState().opd.queues.length, 1)

    // Login A resolves late — must be completely ignored
    loginADeferred.resolve(
      makeJsonResponse({ access: 'access-a', refresh: 'refresh-a' })
    )
    await loginAPromise

    const auth = store.getState().auth
    assert.equal(auth.status, 'authenticated')
    assert.equal(auth.user?.username, 'nurse_b')
    assert.equal(auth.accessToken, 'access-b')
    assert.equal(auth.refreshToken, 'refresh-b')
    assert.equal(store.getState().beds.hospitalData?.hospitalCode, 'hosp-002')
    assert.equal(store.getState().opd.queues.length, 1)
  })

  it('ignores delayed Login A failure after Login B succeeds', async () => {
    const loginADeferred = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/auth/login')) {
        const body = JSON.parse(options.body || '{}')
        if (body.username === 'user_a') {
          return loginADeferred.promise
        }
        return makeJsonResponse({
          access: 'access-b',
          refresh: 'refresh-b',
        })
      }
      if (url.includes('/auth/me')) {
        return makeJsonResponse({
          username: 'citizen_b',
          role: 'PUBLIC_USER',
          hospitalCode: null,
          savedCity: 'Jaipur',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    const loginAPromise = store.dispatch(
      loginAndLoadProfile({ username: 'user_a', password: 'wrong' })
    )
    await store.dispatch(
      loginAndLoadProfile({ username: 'citizen_b', password: 'pw-b' })
    )

    assert.equal(store.getState().auth.status, 'authenticated')
    assert.equal(store.getState().auth.user?.username, 'citizen_b')

    loginADeferred.resolve(
      makeJsonResponse({ detail: 'Invalid credentials for A' }, 401)
    )
    await loginAPromise

    const auth = store.getState().auth
    assert.equal(auth.status, 'authenticated')
    assert.equal(auth.user?.username, 'citizen_b')
    assert.equal(auth.accessToken, 'access-b')
    assert.equal(auth.error, null)
  })

  it('ignores pending login resolution/rejection after logout, expireSession, and lockSession', async () => {
    for (const [label, boundaryAction] of [
      ['logout', () => logout()],
      ['expireSession', () => expireSession('Expired')],
      ['lockSession', () => lockSession('Locked')],
    ]) {
      const loginDeferred = createDeferred()

      globalThis.fetch = async (url) => {
        if (url.includes('/auth/login')) {
          return loginDeferred.promise
        }
        if (url.includes('/auth/me')) {
          return makeJsonResponse({
            username: 'late_user',
            role: 'PUBLIC_USER',
            hospitalCode: null,
            savedCity: 'Pune',
          })
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      }

      const store = createTestStore()
      const loginPromise = store.dispatch(
        loginAndLoadProfile({ username: 'late_user', password: 'pw' })
      )

      store.dispatch(boundaryAction())
      const statusAfterBoundary = store.getState().auth.status
      const errorAfterBoundary = store.getState().auth.error

      loginDeferred.resolve(
        makeJsonResponse({ access: 'late-access', refresh: 'late-refresh' })
      )
      await loginPromise

      const auth = store.getState().auth
      assert.equal(auth.accessToken, null, `${label}: accessToken restored`)
      assert.equal(auth.user, null, `${label}: user restored`)
      assert.equal(auth.status, statusAfterBoundary, `${label}: status overwritten`)
      assert.equal(auth.error, errorAfterBoundary, `${label}: error overwritten`)
    }
  })

  it('ignores direct stale fulfilled/rejected action dispatches whose requestId does not match', () => {
    const store = createTestStore()
    store.dispatch({
      type: loginAndLoadProfile.pending.type,
      meta: { requestId: 'req-b', arg: { username: 'b', password: 'pw' } },
    })

    // Stale fulfillment from req-a must be ignored
    store.dispatch({
      type: loginAndLoadProfile.fulfilled.type,
      meta: { requestId: 'req-a', arg: { username: 'a', password: 'pw' } },
      payload: {
        accessToken: 'stale-a',
        refreshToken: 'stale-ra',
        user: { username: 'a', role: 'PUBLIC_USER', hospitalCode: null },
      },
    })
    assert.equal(store.getState().auth.accessToken, null)
    assert.equal(store.getState().auth.status, 'loading')

    // Stale rejection from req-a must also be ignored
    store.dispatch({
      type: loginAndLoadProfile.rejected.type,
      meta: { requestId: 'req-a', arg: { username: 'a', password: 'pw' } },
      payload: { message: 'Stale error', type: 'credentials' },
    })
    assert.equal(store.getState().auth.status, 'loading')
    assert.equal(store.getState().auth.error, null)
  })

  it('ignores delayed fulfillment after cancelPendingLogin (portal/mode switch)', async () => {
    const loginDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/auth/login')) {
        return loginDeferred.promise
      }
      if (url.includes('/auth/me')) {
        return makeJsonResponse({
          username: 'early_user',
          role: 'PUBLIC_USER',
          hospitalCode: null,
          savedCity: 'New Delhi',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    const loginPromise = store.dispatch(
      loginAndLoadProfile({ username: 'early_user', password: 'pw' })
    )
    assert.equal(store.getState().auth.status, 'loading')
    assert.ok(store.getState().auth.activeLoginRequestId)

    // User switches portal or mode while login is pending
    store.dispatch(cancelPendingLogin())
    assert.equal(store.getState().auth.activeLoginRequestId, null)
    assert.equal(store.getState().auth.status, 'idle')
    assert.equal(store.getState().auth.error, null)

    loginDeferred.resolve(
      makeJsonResponse({ access: 'early-access', refresh: 'early-refresh' })
    )
    await loginPromise

    const auth = store.getState().auth
    assert.equal(auth.status, 'idle')
    assert.equal(auth.user, null)
    assert.equal(auth.accessToken, null)
    assert.equal(auth.refreshToken, null)
    assert.equal(auth.error, null)
    assert.equal(auth.activeLoginRequestId, null)
  })

  it('ignores delayed rejection after cancelPendingLogin (portal/mode switch)', async () => {
    const loginDeferred = createDeferred()

    globalThis.fetch = async (url) => {
      if (url.includes('/auth/login')) {
        return loginDeferred.promise
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()
    const loginPromise = store.dispatch(
      loginAndLoadProfile({ username: 'wrong_user', password: 'wrong' })
    )
    assert.equal(store.getState().auth.status, 'loading')

    store.dispatch(cancelPendingLogin())
    loginDeferred.resolve(
      makeJsonResponse({ detail: 'Invalid credentials' }, 401)
    )
    await loginPromise

    const auth = store.getState().auth
    assert.equal(auth.status, 'idle')
    assert.equal(auth.error, null)
    assert.equal(auth.errorType, null)
    assert.equal(auth.user, null)
    assert.equal(auth.accessToken, null)
  })

  it('authenticates only Request B when Request A is cancelled and both resolve later', async () => {
    const loginADeferred = createDeferred()
    const loginBDeferred = createDeferred()

    globalThis.fetch = async (url, options = {}) => {
      if (url.includes('/auth/login')) {
        const body = JSON.parse(options.body || '{}')
        if (body.username === 'user_a') {
          return loginADeferred.promise
        }
        return loginBDeferred.promise
      }
      if (url.includes('/auth/me')) {
        if (options.headers?.Authorization === 'Bearer access-a') {
          return makeJsonResponse({
            username: 'user_a',
            role: 'PUBLIC_USER',
            hospitalCode: null,
          })
        }
        return makeJsonResponse({
          username: 'staff_b',
          role: 'TRIAGE_NURSE',
          hospitalCode: 'hosp-001',
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const store = createTestStore()

    // Request A starts, then user switches portal (cancel)
    const promiseA = store.dispatch(
      loginAndLoadProfile({ username: 'user_a', password: 'pw-a' })
    )
    store.dispatch(cancelPendingLogin())

    // Request B starts in the new portal
    const promiseB = store.dispatch(
      loginAndLoadProfile({ username: 'staff_b', password: 'pw-b' })
    )

    // Delayed A resolves first — must be ignored completely
    loginADeferred.resolve(
      makeJsonResponse({ access: 'access-a', refresh: 'refresh-a' })
    )
    await promiseA

    assert.equal(store.getState().auth.user, null)
    assert.equal(store.getState().auth.accessToken, null)
    assert.equal(store.getState().auth.status, 'loading')

    // Now Request B resolves — only B authenticates
    loginBDeferred.resolve(
      makeJsonResponse({ access: 'access-b', refresh: 'refresh-b' })
    )
    await promiseB

    const auth = store.getState().auth
    assert.equal(auth.status, 'authenticated')
    assert.equal(auth.user?.username, 'staff_b')
    assert.equal(auth.user?.role, 'TRIAGE_NURSE')
    assert.equal(auth.accessToken, 'access-b')
    assert.equal(auth.refreshToken, 'refresh-b')
    assert.equal(auth.error, null)
  })
})
