import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_IDLE_WARNING_MS,
  computeIdleState,
  parseIdleConfig,
} from './idleLock.js'

describe('parseIdleConfig', () => {
  it('falls back to 5m timeout and 60s warning for invalid values', () => {
    assert.deepEqual(parseIdleConfig({}), {
      timeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
      warningMs: DEFAULT_IDLE_WARNING_MS,
    })
    assert.deepEqual(
      parseIdleConfig({ timeoutMs: 'abc', warningMs: '-10' }),
      {
        timeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
        warningMs: DEFAULT_IDLE_WARNING_MS,
      }
    )
    assert.deepEqual(
      parseIdleConfig({ timeoutMs: '0', warningMs: '' }),
      {
        timeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
        warningMs: DEFAULT_IDLE_WARNING_MS,
      }
    )
  })

  it('clamps warningMs strictly below timeoutMs when timeout is short', () => {
    assert.deepEqual(
      parseIdleConfig({ timeoutMs: '15000', warningMs: '60000' }),
      {
        timeoutMs: 15_000,
        warningMs: 7_500,
      }
    )
    assert.deepEqual(
      parseIdleConfig({ timeoutMs: '20000', warningMs: '20000' }),
      {
        timeoutMs: 20_000,
        warningMs: 10_000,
      }
    )
  })

  it('parses valid positive numeric strings', () => {
    assert.deepEqual(
      parseIdleConfig({ timeoutMs: '120000', warningMs: '30000' }),
      {
        timeoutMs: 120_000,
        warningMs: 30_000,
      }
    )
  })
})

describe('computeIdleState', () => {
  it('reports active state before warning window', () => {
    const start = 1_000_000
    const state = computeIdleState({
      nowMs: start + 120_000,
      lastActivityAt: start,
      timeoutMs: 300_000,
      warningMs: 60_000,
    })
    assert.equal(state.isLocked, false)
    assert.equal(state.isWarning, false)
    assert.equal(state.remainingMs, 180_000)
    assert.equal(state.remainingSeconds, 180)
  })

  it('reports warning state inside final warning window', () => {
    const start = 1_000_000
    const state = computeIdleState({
      nowMs: start + 255_500,
      lastActivityAt: start,
      timeoutMs: 300_000,
      warningMs: 60_000,
    })
    assert.equal(state.isLocked, false)
    assert.equal(state.isWarning, true)
    assert.equal(state.remainingMs, 44_500)
    assert.equal(state.remainingSeconds, 45)
  })

  it('locks immediately at expiry and after simulated tab sleep wall-clock jump', () => {
    const start = 1_000_000
    const exact = computeIdleState({
      nowMs: start + 300_000,
      lastActivityAt: start,
      timeoutMs: 300_000,
      warningMs: 60_000,
    })
    assert.equal(exact.isLocked, true)
    assert.equal(exact.isWarning, false)
    assert.equal(exact.remainingSeconds, 0)

    const slept = computeIdleState({
      nowMs: start + 900_000,
      lastActivityAt: start,
      timeoutMs: 300_000,
      warningMs: 60_000,
    })
    assert.equal(slept.isLocked, true)
    assert.equal(slept.isWarning, false)
    assert.equal(slept.remainingMs, 0)
  })
})
