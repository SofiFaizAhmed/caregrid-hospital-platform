import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fetchPublicTokenStatus } from '../services/api.js'
import {
  INITIAL_TOKEN_FEED_STATE,
  applyTokenFailure,
  applyTokenSuccess,
  beginTokenLookup,
  canShowActiveInstructions,
  clearTokenLookup,
  getCurrentUtcDateString,
  getServiceDateState,
  getTokenPositionMessage,
  getTokenStatusMeta,
  invalidateOnInputChange,
  isPreviousDayToken,
  isTerminalTokenStatus,
  normalizeTrackingCode,
  shouldPollTokenStatus,
  validateTrackingCode,
} from './tokenTracker.js'

const TODAY_UTC = getCurrentUtcDateString()

const TOKEN_A = {
  trackingCode: 'CG-AAAA-1111',
  displayNumber: 'GEN-001',
  hospitalName: 'City General Hospital',
  department: 'General Medicine OPD',
  status: 'WAITING',
  priority: 'NORMAL',
  serviceDate: TODAY_UTC,
  patientsAhead: 2,
  updatedAt: '2026-12-22T16:00:00Z',
}

describe('tokenTracker pure helpers & hardening guards', () => {
  it('normalizes tracking codes and rejects blank inputs', () => {
    assert.equal(normalizeTrackingCode('  cg-9z3c-7m4k  '), 'CG-9Z3C-7M4K')
    assert.equal(normalizeTrackingCode(''), '')
    assert.equal(normalizeTrackingCode('   '), '')
    assert.equal(normalizeTrackingCode(null), '')
  })

  it('detects terminal vs active polling statuses (including previous-day, 404, and 429)', () => {
    assert.equal(isTerminalTokenStatus('COMPLETED'), true)
    assert.equal(isTerminalTokenStatus('CANCELLED'), true)
    assert.equal(isTerminalTokenStatus('WAITING'), false)
    assert.equal(isTerminalTokenStatus('CALLED'), false)
    assert.equal(isTerminalTokenStatus('IN_CONSULTATION'), false)
    assert.equal(isTerminalTokenStatus('TEMPORARILY_UNAVAILABLE'), false)

    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'live', isPreviousDay: false }),
      true
    )
    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'stale', isPreviousDay: false }),
      true
    )
    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'unavailable', isPreviousDay: false }),
      true
    )
    // Stop on 429, 404, previous-day, and terminal statuses
    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'rate_limited', isPreviousDay: false }),
      false
    )
    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'not_found', isPreviousDay: false }),
      false
    )
    assert.equal(
      shouldPollTokenStatus(TOKEN_A, { viewStatus: 'live', isPreviousDay: true }),
      false
    )
    assert.equal(
      shouldPollTokenStatus(
        { ...TOKEN_A, status: 'COMPLETED' },
        { viewStatus: 'live', isPreviousDay: false }
      ),
      false
    )
    assert.equal(
      shouldPollTokenStatus(
        { ...TOKEN_A, status: 'CANCELLED' },
        { viewStatus: 'live', isPreviousDay: false }
      ),
      false
    )
  })

  it('flags previous-day tokens, hides queue position, and suppresses active instructions & polling', () => {
    assert.equal(isPreviousDayToken('2026-12-21', '2026-12-22'), true)
    assert.equal(isPreviousDayToken('2026-12-22', '2026-12-22'), false)
    assert.equal(isPreviousDayToken('2026-12-23', '2026-12-22'), false)
    assert.equal(isPreviousDayToken('not-a-date', '2026-12-22'), false)

    const oldToken = { ...TOKEN_A, serviceDate: '2026-12-21', status: 'CALLED', patientsAhead: 0 }
    const msg = getTokenPositionMessage(oldToken, { isPreviousDay: true, isStale: false })
    assert.match(msg, /previous-day/i)
    assert.doesNotMatch(msg, /proceed/i)
    assert.doesNotMatch(msg, /0 patients/i)

    assert.equal(
      canShowActiveInstructions(oldToken, { viewStatus: 'live', isPreviousDay: true }),
      false
    )
    assert.equal(
      shouldPollTokenStatus(oldToken, { viewStatus: 'live', isPreviousDay: true }),
      false
    )
  })

  it('keeps missing patientsAhead strictly distinct from 0', () => {
    const nextInLine = getTokenPositionMessage({ ...TOKEN_A, patientsAhead: 0 })
    assert.match(nextInLine, /0 patients ahead/i)
    assert.match(nextInLine, /next in line/i)

    for (const missing of [null, undefined, '', -1, 1.5, NaN, false]) {
      const msg = getTokenPositionMessage({ ...TOKEN_A, patientsAhead: missing })
      assert.equal(msg, 'Queue position unavailable.')
    }
  })

  it('suppresses active consultation instructions on stale or rate_limited CALLED / IN_CONSULTATION tokens', () => {
    for (const status of ['CALLED', 'IN_CONSULTATION']) {
      const activeTok = { ...TOKEN_A, status, patientsAhead: 0 }
      assert.equal(
        canShowActiveInstructions(activeTok, { viewStatus: 'live', isPreviousDay: false }),
        true
      )
      assert.equal(
        canShowActiveInstructions(activeTok, { viewStatus: 'stale', isPreviousDay: false }),
        false
      )
      assert.equal(
        canShowActiveInstructions(activeTok, { viewStatus: 'rate_limited', isPreviousDay: false }),
        false
      )
      const staleMsg = getTokenPositionMessage(activeTok, { isStale: true })
      assert.match(staleMsg, /outdated/i)
      assert.doesNotMatch(staleMsg, /proceed/i)
    }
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

    state = beginTokenLookup(state, { requestId: 1, trackingCode: 'CG-AAAA-1111' })
    state = beginTokenLookup(state, { requestId: 2, trackingCode: 'CG-BBBB-2222' })
    state = beginTokenLookup(state, { requestId: 3, trackingCode: 'CG-AAAA-1111' })

    state = applyTokenSuccess(state, {
      requestId: 3,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, patientsAhead: 0, status: 'CALLED' },
      checkedAt: '2026-12-22T16:05:00Z',
    })
    assert.equal(state.token.status, 'CALLED')

    const afterLateA1 = applyTokenSuccess(state, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, patientsAhead: 5, status: 'WAITING' },
      checkedAt: '2026-12-22T16:01:00Z',
    })
    assert.equal(afterLateA1.token.status, 'CALLED')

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
    assert.equal(
      shouldPollTokenStatus(sRate.token, { viewStatus: sRate.status, isPreviousDay: false }),
      false
    )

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
    assert.equal(
      shouldPollTokenStatus(s404.token, { viewStatus: s404.status, isPreviousDay: false }),
      false
    )

    const cleared = clearTokenLookup(s404)
    assert.equal(cleared.activeCode, '')
    assert.equal(cleared.status, 'idle')
    assert.equal(cleared.token, null)
  })

  it('normalizes pasted separators and rejects patient refs and queue numbers locally', () => {
    assert.equal(normalizeTrackingCode('  cg-ab12-cd34  '), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('CG–AB12—CD34'), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('CG AB12 CD34'), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('CGAB12CD34'), 'CG-AB12-CD34')

    for (const validInput of [
      '  cg-ab12-cd34  ',
      'CG–AB12—CD34',
      'CG AB12 CD34',
      'CGAB12CD34',
    ]) {
      const check = validateTrackingCode(validInput)
      assert.equal(check.valid, true, `Expected valid: ${validInput}`)
      assert.equal(check.normalizedCode, 'CG-AB12-CD34')
      assert.equal(check.error, null)
    }

    for (const rejected of ['1042', 'REF-101', 'GEN-001', 'CARD-002', '']) {
      const check = validateTrackingCode(rejected)
      assert.equal(check.valid, false, `Expected rejected: ${rejected}`)
      assert.equal(
        check.error,
        'Use the private code on your receipt, formatted CG-XXXX-XXXX.'
      )
    }
  })

  it('clears displayed visit, instructions, errors, and polling immediately when input changes without submitting', () => {
    let state = beginTokenLookup(INITIAL_TOKEN_FEED_STATE, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
    })
    state = applyTokenSuccess(state, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, status: 'CALLED', patientsAhead: 0 },
      checkedAt: '2026-12-25T16:00:00Z',
    })
    assert.equal(
      canShowActiveInstructions(state.token, {
        viewStatus: state.status,
        isPreviousDay: false,
      }),
      true
    )

    // Typing a different code WITHOUT submitting invalidates immediately
    const edited = invalidateOnInputChange(state, 'CG-BBBB-2222')
    assert.equal(edited.activeCode, '')
    assert.equal(edited.status, 'idle')
    assert.equal(edited.token, null)
    assert.equal(edited.errorMessage, null)
    assert.equal(edited.requestSeq, 2)
    assert.equal(
      shouldPollTokenStatus(edited.token, {
        viewStatus: edited.status,
        isPreviousDay: false,
      }),
      false
    )

    // Late response for the old code is ignored
    const afterLateOld = applyTokenSuccess(edited, {
      requestId: 1,
      trackingCode: 'CG-AAAA-1111',
      payload: { ...TOKEN_A, status: 'CALLED', patientsAhead: 0 },
      checkedAt: '2026-12-25T16:01:00Z',
    })
    assert.equal(afterLateOld.token, null)
    assert.equal(afterLateOld.status, 'idle')

    // Editing to equivalent formatted text of the SAME active code keeps it intact
    const sameCodeEdit = invalidateOnInputChange(state, '  cg ab12 cd34  ')
    assert.equal(sameCodeEdit.token, null)
    const untouched = invalidateOnInputChange(state, '  cg-aaaa-1111 ')
    assert.equal(untouched, state)
  })

  it('sends POST /api/core/public/tokens/lookup with JSON body and zero code in URL', async () => {
    const originalFetch = globalThis.fetch
    let capturedUrl = ''
    let capturedOptions = null

    globalThis.fetch = async (url, options) => {
      capturedUrl = String(url)
      capturedOptions = options
      return new Response(JSON.stringify(TOKEN_A), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    try {
      const result = await fetchPublicTokenStatus('  cg-aaaa-1111 ')
      assert.equal(result.trackingCode, 'CG-AAAA-1111')
      assert.ok(capturedUrl.endsWith('/api/core/public/tokens/lookup'))
      assert.equal(capturedUrl.includes('AAAA'), false)
      assert.equal(capturedUrl.includes('?'), false)
      assert.equal(capturedOptions.method, 'POST')
      assert.equal(capturedOptions.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(capturedOptions.body), {
        trackingCode: 'CG-AAAA-1111',
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('enforces verified serviceDate parity (unverified/invalid/future/previous_day/today & UTC rollover)', () => {
    const todayUtc = '2026-12-26'
    const yesterdayUtc = '2026-12-25'
    const tomorrowUtc = '2026-12-27'

    // (a) Missing, invalid, or future serviceDate -> 'unverified', no live call, no polling
    for (const badDate of [undefined, null, '', 'not-a-date', '2026-02-30', '2099-01-01']) {
      const called = { ...TOKEN_A, status: 'CALLED', patientsAhead: 0, serviceDate: badDate }
      assert.equal(getServiceDateState(badDate, todayUtc), 'unverified')
      assert.equal(
        canShowActiveInstructions(called, { viewStatus: 'live', todayUtc }),
        false
      )
      assert.equal(
        shouldPollTokenStatus(called, { viewStatus: 'live', todayUtc }),
        false
      )
      const msg = getTokenPositionMessage(called, { todayUtc })
      assert.equal(/your turn/i.test(msg), false)
      assert.match(msg, /service date unavailable/i)
    }

    // (b) Previous-day CALLED -> 'previous_day', suppressed instructions & polling
    const prev = { ...TOKEN_A, status: 'CALLED', patientsAhead: 0, serviceDate: yesterdayUtc }
    assert.equal(getServiceDateState(yesterdayUtc, todayUtc), 'previous_day')
    assert.equal(canShowActiveInstructions(prev, { viewStatus: 'live', todayUtc }), false)
    assert.equal(shouldPollTokenStatus(prev, { viewStatus: 'live', todayUtc }), false)
    assert.match(getTokenPositionMessage(prev, { todayUtc }), /previous-day/i)

    // (c) Today verified CALLED -> live instructions & polling; UTC midnight rollover flips to previous_day
    const liveToday = { ...TOKEN_A, status: 'CALLED', patientsAhead: 0, serviceDate: todayUtc }
    assert.equal(getServiceDateState(todayUtc, todayUtc), 'today')
    assert.equal(canShowActiveInstructions(liveToday, { viewStatus: 'live', todayUtc }), true)
    assert.equal(shouldPollTokenStatus(liveToday, { viewStatus: 'live', todayUtc }), true)
    assert.match(getTokenPositionMessage(liveToday, { todayUtc }), /your turn/i)

    // Cross UTC midnight to next day -> automatically treated as previous_day
    assert.equal(getServiceDateState(todayUtc, tomorrowUtc), 'previous_day')
    assert.equal(
      canShowActiveInstructions(liveToday, { viewStatus: 'live', todayUtc: tomorrowUtc }),
      false
    )
    assert.equal(
      shouldPollTokenStatus(liveToday, { viewStatus: 'live', todayUtc: tomorrowUtc }),
      false
    )
  })

  it('separates CALLED, IN_CONSULTATION, and COMPLETED messages cleanly', () => {
    const todayUtc = '2026-12-26'
    const called = { ...TOKEN_A, status: 'CALLED', patientsAhead: 0, serviceDate: todayUtc }
    const inConsult = { ...TOKEN_A, status: 'IN_CONSULTATION', patientsAhead: 0, serviceDate: todayUtc }
    const completed = { ...TOKEN_A, status: 'COMPLETED', patientsAhead: null, serviceDate: todayUtc }

    assert.equal(
      getTokenPositionMessage(called, { todayUtc }),
      "It's your turn — please proceed to the consultation desk."
    )
    assert.equal(
      getTokenPositionMessage(inConsult, { todayUtc }),
      'Your consultation is in progress.'
    )
    assert.equal(
      /your turn/i.test(getTokenPositionMessage(inConsult, { todayUtc })),
      false
    )
    assert.equal(
      getTokenPositionMessage(completed, { todayUtc }),
      'Visit completed.'
    )

    // Previous-day / unverified still suppress IN_CONSULTATION message
    const prevConsult = { ...inConsult, serviceDate: '2026-12-25' }
    assert.match(getTokenPositionMessage(prevConsult, { todayUtc }), /previous-day/i)
    const badConsult = { ...inConsult, serviceDate: '2099-01-01' }
    assert.match(getTokenPositionMessage(badConsult, { todayUtc }), /service date unavailable/i)
  })
})
