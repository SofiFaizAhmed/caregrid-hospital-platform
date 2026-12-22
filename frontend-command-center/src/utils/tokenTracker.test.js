import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  INITIAL_TOKEN_FEED_STATE,
  applyTokenFailure,
  applyTokenSuccess,
  beginTokenLookup,
  clearTokenLookup,
  getTokenStatusMeta,
  isTerminalTokenStatus,
  normalizeTrackingCode,
  shouldPollTokenStatus,
} from './tokenTracker.js'

const TOKEN_A = {
  trackingCode: 'CG-AAAA-1111',
  displayNumber: 'GEN-001',
  hospitalName: 'City General Hospital',
  department: 'General Medicine OPD',
  status: 'WAITING',
  priority: 'NORMAL',
  serviceDate: '2026-12-22',
  patientsAhead: 2,
  updatedAt: '2026-12-22T16:00:00Z',
}

describe('tokenTracker pure helpers & state transitions', () => {
  it('normalizes tracking codes and rejects blank inputs', () => {
    assert.equal(normalizeTrackingCode('  cg-9z3c-7m4k  '), 'CG-9Z3C-7M4K')
    assert.equal(normalizeTrackingCode(''), '')
    assert.equal(normalizeTrackingCode('   '), '')
    assert.equal(normalizeTrackingCode(null), '')
  })

  it('detects terminal vs active polling statuses accurately', () => {
    assert.equal(isTerminalTokenStatus('COMPLETED'), true)
    assert.equal(isTerminalTokenStatus('CANCELLED'), true)
    assert.equal(isTerminalTokenStatus('WAITING'), false)
    assert.equal(isTerminalTokenStatus('CALLED'), false)
    assert.equal(isTerminalTokenStatus('IN_CONSULTATION'), false)
    assert.equal(isTerminalTokenStatus('TEMPORARILY_UNAVAILABLE'), false)

    assert.equal(shouldPollTokenStatus('WAITING'), true)
    assert.equal(shouldPollTokenStatus('CALLED'), true)
    assert.equal(shouldPollTokenStatus('IN_CONSULTATION'), true)
    assert.equal(shouldPollTokenStatus('TEMPORARILY_UNAVAILABLE'), true)
    assert.equal(shouldPollTokenStatus('COMPLETED'), false)
    assert.equal(shouldPollTokenStatus('CANCELLED'), false)
    assert.equal(shouldPollTokenStatus('WEIRD_STATUS'), false)
  })

  it('maps all 6 known statuses and falls back to neutral Status Unknown', () => {
    assert.equal(getTokenStatusMeta('WAITING').label, 'Waiting')
    assert.equal(getTokenStatusMeta('CALLED').label, 'Called')
    assert.equal(
      getTokenStatusMeta('TEMPORARILY_UNAVAILABLE').label,
      'Temporarily Unavailable'
    )
    assert.equal(getTokenStatusMeta('IN_CONSULTATION').label, 'In Consultation')
    assert.equal(getTokenStatusMeta('COMPLETED').label, 'Completed')
    assert.equal(getTokenStatusMeta('CANCELLED').label, 'Cancelled')

    for (const bad of [undefined, null, '', 'NO_SHOW', 'RANDOM_STATE']) {
      const meta = getTokenStatusMeta(bad)
      assert.equal(meta.key, 'UNKNOWN')
      assert.equal(meta.label, 'Status Unknown')
      assert.match(meta.badgeClass, /secondary/)
    }
  })

  it('ignores delayed responses and errors during rapid Token A -> Token B -> Token A switching', () => {
    let state = INITIAL_TOKEN_FEED_STATE

    // A (1)
    state = beginTokenLookup(state, { requestId: 1, trackingCode: 'CG-AAAA-1111' })
    // B (2)
    state = beginTokenLookup(state, { requestId: 2, trackingCode: 'CG-BBBB-2222' })
    // A (3)
    state = beginTokenLookup(state, { requestId: 3, trackingCode: 'CG-AAAA-1111' })

    // A (3) succeeds first
    state = applyTokenSuccess(state, {
      requestId: 3,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, patientsAhead: 0, status: 'CALLED' },
      checkedAt: '2026-12-22T16:05:00Z',
    })
    assert.equal(state.token.status, 'CALLED')
    assert.equal(state.token.patientsAhead, 0)

    // Delayed A (1) arrives late — ignored
    const afterLateA1 = applyTokenSuccess(state, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, patientsAhead: 5, status: 'WAITING' },
      checkedAt: '2026-12-22T16:01:00Z',
    })
    assert.equal(afterLateA1.token.status, 'CALLED')
    assert.equal(afterLateA1.token.patientsAhead, 0)

    // Delayed B (2) error arrives late — ignored
    const afterLateB2 = applyTokenFailure(afterLateA1, {
      requestId: 2,
      trackingCode: 'CG-BBBB-2222',
      errorType: 'not_found',
      errorMessage: 'Old B not found',
    })
    assert.equal(afterLateB2.status, 'live')
    assert.equal(afterLateB2.token.trackingCode, 'CG-AAAA-1111')
  })

  it('handles 404 clearing prior token, stale after live load, unavailable initially, and 429 rate_limited', () => {
    // Initial network failure -> unavailable
    let s1 = beginTokenLookup(INITIAL_TOKEN_FEED_STATE, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
    })
    s1 = applyTokenFailure(s1, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
      errorType: 'network',
      errorMessage: 'Backend unreachable',
    })
    assert.equal(s1.status, 'unavailable')
    assert.equal(s1.token, null)

    // Live load -> transient failure -> stale (retains last known token)
    let s2 = beginTokenLookup(s1, {
      requestId: 2,
      trackingCode: 'CG-AAAA-1111',
    })
    s2 = applyTokenSuccess(s2, {
      requestId: 2,
      trackingCode: 'CG-AAAA-1111',
      payload: TOKEN_A,
      checkedAt: '2026-12-22T16:10:00Z',
    })
    s2 = beginTokenLookup(s2, {
      requestId: 3,
      trackingCode: 'CG-AAAA-1111',
      isBackground: true,
    })
    s2 = applyTokenFailure(s2, {
      requestId: 3,
      trackingCode: 'CG-AAAA-1111',
      errorType: 'network',
      errorMessage: 'Timeout',
    })
    assert.equal(s2.status, 'stale')
    assert.equal(s2.token.trackingCode, 'CG-AAAA-1111')
    assert.equal(s2.lastCheckedAt, '2026-12-22T16:10:00Z')

    // 429 -> rate_limited (keeps token visible during polling)
    let sRate = beginTokenLookup(s2, {
      requestId: 4,
      trackingCode: 'CG-AAAA-1111',
      isBackground: true,
    })
    sRate = applyTokenFailure(sRate, {
      requestId: 4,
      trackingCode: 'CG-AAAA-1111',
      errorType: 'rate_limit',
      errorMessage: 'Too many requests',
    })
    assert.equal(sRate.status, 'rate_limited')
    assert.equal(sRate.token.trackingCode, 'CG-AAAA-1111')

    // 404 -> not_found clears previous token completely
    let s404 = beginTokenLookup(sRate, {
      requestId: 5,
      trackingCode: 'CG-AAAA-1111',
    })
    s404 = applyTokenFailure(s404, {
      requestId: 5,
      trackingCode: 'CG-AAAA-1111',
      errorType: 'not_found',
      errorMessage: 'Not found',
    })
    assert.equal(s404.status, 'not_found')
    assert.equal(s404.token, null)
    assert.equal(s404.lastCheckedAt, null)

    // Clear resets everything and bumps requestSeq
    const cleared = clearTokenLookup(s404)
    assert.equal(cleared.activeCode, '')
    assert.equal(cleared.status, 'idle')
    assert.equal(cleared.token, null)
    assert.equal(cleared.requestSeq, 6)
  })
})
