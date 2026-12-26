import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  TRACKING_CODE_FORMAT_ERROR,
  canShowActiveInstructions,
  getPositionMessage,
  getServiceDateState,
  normalizeTrackingCode,
  shouldInvalidateOnInputChange,
  shouldPollToken,
  validateTrackingCode,
} from './tokenTrackerRules.js'

const TODAY_UTC = '2026-12-26'
const YESTERDAY_UTC = '2026-12-25'

describe('public-status-portal tokenTrackerRules parity', () => {
  it('suppresses call instructions, queue position, and polling for a previous-day CALLED token', () => {
    const previousDayCalled = {
      trackingCode: 'CG-9K8J-7H6G',
      displayNumber: 'GEN-002',
      status: 'CALLED',
      priority: 'URGENT',
      serviceDate: YESTERDAY_UTC,
      patientsAhead: 0,
    }

    assert.equal(getServiceDateState(previousDayCalled.serviceDate, TODAY_UTC), 'previous_day')
    assert.equal(
      canShowActiveInstructions(previousDayCalled, {
        connectionState: 'live',
        todayUtc: TODAY_UTC,
      }),
      false
    )
    assert.equal(
      shouldPollToken(previousDayCalled, {
        activeQuery: 'CG-9K8J-7H6G',
        connectionState: 'live',
        todayUtc: TODAY_UTC,
      }),
      false
    )
    const msg = getPositionMessage(previousDayCalled, {
      connectionState: 'live',
      todayUtc: TODAY_UTC,
    })
    assert.match(msg, /previous-day/i)
    assert.equal(/your turn/i.test(msg), false)
  })

  it('fails safe when serviceDate is missing, invalid, or future on a CALLED token', () => {
    const badDates = [undefined, null, '', 'not-a-date', '2026-02-30', '2026-12-27']
    for (const badDate of badDates) {
      const token = {
        trackingCode: 'CG-9K8J-7H6G',
        displayNumber: 'GEN-002',
        status: 'CALLED',
        priority: 'NORMAL',
        serviceDate: badDate,
        patientsAhead: 0,
      }
      assert.equal(getServiceDateState(badDate, TODAY_UTC), 'unverified')
      assert.equal(
        canShowActiveInstructions(token, {
          connectionState: 'live',
          todayUtc: TODAY_UTC,
        }),
        false
      )
      assert.equal(
        shouldPollToken(token, {
          activeQuery: 'CG-9K8J-7H6G',
          connectionState: 'live',
          todayUtc: TODAY_UTC,
        }),
        false
      )
      const msg = getPositionMessage(token, {
        connectionState: 'live',
        todayUtc: TODAY_UTC,
      })
      assert.equal(/your turn/i.test(msg), false)
      assert.match(msg, /service date unavailable/i)
    }
  })

  it('displays live call instructions and continues polling for today fresh CALLED token', () => {
    const todayCalled = {
      trackingCode: 'CG-9K8J-7H6G',
      displayNumber: 'GEN-002',
      status: 'CALLED',
      priority: 'NORMAL',
      serviceDate: TODAY_UTC,
      patientsAhead: 0,
    }

    assert.equal(getServiceDateState(todayCalled.serviceDate, TODAY_UTC), 'today')
    assert.equal(
      canShowActiveInstructions(todayCalled, {
        connectionState: 'live',
        todayUtc: TODAY_UTC,
      }),
      true
    )
    assert.equal(
      shouldPollToken(todayCalled, {
        activeQuery: 'CG-9K8J-7H6G',
        connectionState: 'live',
        todayUtc: TODAY_UTC,
      }),
      true
    )
    const msg = getPositionMessage(todayCalled, {
      connectionState: 'live',
      todayUtc: TODAY_UTC,
    })
    assert.match(msg, /your turn/i)

    // Stale snapshots hide live instructions
    assert.equal(
      canShowActiveInstructions(todayCalled, {
        connectionState: 'stale',
        todayUtc: TODAY_UTC,
      }),
      false
    )
    assert.equal(
      /your turn/i.test(
        getPositionMessage(todayCalled, {
          connectionState: 'stale',
          todayUtc: TODAY_UTC,
        })
      ),
      false
    )
  })

  it('normalizes pasted separators/case, rejects patient refs & queue numbers locally, and flags input edits', () => {
    assert.equal(normalizeTrackingCode('  cg-ab12-cd34  '), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('cg\u2013ab12\u2014cd34'), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('cg ab12 cd34'), 'CG-AB12-CD34')
    assert.equal(normalizeTrackingCode('CGAB12CD34'), 'CG-AB12-CD34')

    const valid = validateTrackingCode('cg\u2013ab12\u2014cd34')
    assert.deepEqual(valid, {
      valid: true,
      normalizedCode: 'CG-AB12-CD34',
      error: null,
    })

    for (const bad of ['', '   ', '1042', 'REF-101', 'GEN-001', 'CG-12-34']) {
      const result = validateTrackingCode(bad)
      assert.equal(result.valid, false, `Expected invalid for ${bad}`)
      assert.equal(result.error, TRACKING_CODE_FORMAT_ERROR)
    }

    // Editing to a different value invalidates immediately; equivalent formatting keeps state
    assert.equal(shouldInvalidateOnInputChange('CG-AB12-CD34', 'CG-AB12-CD35'), true)
    assert.equal(shouldInvalidateOnInputChange('CG-AB12-CD34', ''), true)
    assert.equal(shouldInvalidateOnInputChange('CG-AB12-CD34', '  cg ab12 cd34 '), false)
    assert.equal(shouldInvalidateOnInputChange('CG-AB12-CD34', 'cg\u2014ab12\u2013cd34'), false)
    assert.equal(shouldInvalidateOnInputChange('', 'CG-AB12-CD34'), false)
  })

  it('separates CALLED, IN_CONSULTATION, and COMPLETED messages cleanly', () => {
    const called = {
      trackingCode: 'CG-9K8J-7H6G',
      displayNumber: 'GEN-002',
      status: 'CALLED',
      priority: 'NORMAL',
      serviceDate: TODAY_UTC,
      patientsAhead: 0,
    }
    const inConsult = { ...called, status: 'IN_CONSULTATION' }
    const completed = { ...called, status: 'COMPLETED', patientsAhead: null }

    assert.equal(
      getPositionMessage(called, { connectionState: 'live', todayUtc: TODAY_UTC }),
      "It's your turn — please proceed to the consultation desk."
    )
    assert.equal(
      getPositionMessage(inConsult, { connectionState: 'live', todayUtc: TODAY_UTC }),
      'Your consultation is in progress.'
    )
    assert.equal(
      /your turn/i.test(
        getPositionMessage(inConsult, { connectionState: 'live', todayUtc: TODAY_UTC })
      ),
      false
    )
    assert.equal(
      getPositionMessage(completed, { connectionState: 'live', todayUtc: TODAY_UTC }),
      'Visit completed.'
    )
  })
})
