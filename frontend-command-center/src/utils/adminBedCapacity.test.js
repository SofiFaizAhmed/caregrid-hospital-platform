import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatAuditMetadata,
  formatCapacitySummary,
  shouldRotateBedAddKey,
  validateAddBedsQuantity,
} from './adminBedCapacity.js'

describe('adminBedCapacity helpers', () => {
  it('validates add-beds quantity strictly as integer 1..50', () => {
    for (const valid of [1, 5, 50, '1', '5', '50', ' 12 ']) {
      const res = validateAddBedsQuantity(valid)
      assert.equal(res.valid, true, `Expected valid for ${JSON.stringify(valid)}`)
      assert.equal(res.value, Number(String(valid).trim()))
      assert.equal(res.error, null)
    }

    for (const invalid of ['', '   ', 'abc', '5a', '2.5', '-1', 0, -1, 2.5, 51, 1000, true, false, null, undefined, NaN]) {
      const res = validateAddBedsQuantity(invalid)
      assert.equal(res.valid, false, `Expected invalid for ${JSON.stringify(invalid)}`)
      assert.equal(res.value, null)
      assert.ok(res.error)
    }
  })

  it('rotates Idempotency-Key only when missing or when ward/quantity changes after error', () => {
    assert.equal(
      shouldRotateBedAddKey({
        previousKey: '',
        lastSubmittedParams: null,
        currentParams: { wardId: 'w1', quantity: 5 },
        hadError: false,
      }),
      true
    )

    // Retry of identical failed request keeps key
    assert.equal(
      shouldRotateBedAddKey({
        previousKey: 'key-1',
        lastSubmittedParams: { wardId: 'w1', quantity: 5 },
        currentParams: { wardId: 'w1', quantity: 5 },
        hadError: true,
      }),
      false
    )

    // Changing quantity after error rotates key
    assert.equal(
      shouldRotateBedAddKey({
        previousKey: 'key-1',
        lastSubmittedParams: { wardId: 'w1', quantity: 5 },
        currentParams: { wardId: 'w1', quantity: 6 },
        hadError: true,
      }),
      true
    )

    // Changing wardId after error rotates key
    assert.equal(
      shouldRotateBedAddKey({
        previousKey: 'key-1',
        lastSubmittedParams: { wardId: 'w1', quantity: 5 },
        currentParams: { wardId: 'w2', quantity: 5 },
        hadError: true,
      }),
      true
    )

    // Changing inputs without prior error keeps key
    assert.equal(
      shouldRotateBedAddKey({
        previousKey: 'key-1',
        lastSubmittedParams: { wardId: 'w1', quantity: 5 },
        currentParams: { wardId: 'w2', quantity: 6 },
        hadError: false,
      }),
      false
    )
  })

  it('formats separated capacity summary without blending pending into operational', () => {
    const separated = formatCapacitySummary({
      physicalCapacity: 25,
      operationalCapacity: 20,
      availableCount: 6,
      pendingCount: 5,
    })
    assert.deepEqual(separated, {
      physicalCapacity: 25,
      operationalCapacity: 20,
      availableCount: 6,
      pendingCount: 5,
    })

    assert.deepEqual(formatCapacitySummary(null), {
      physicalCapacity: 0,
      operationalCapacity: 0,
      availableCount: 0,
      pendingCount: 0,
    })

    assert.deepEqual(
      formatCapacitySummary({
        physicalCapacity: NaN,
        operationalCapacity: -4,
        availableCount: '6',
        pendingCount: undefined,
      }),
      {
        physicalCapacity: 0,
        operationalCapacity: 0,
        availableCount: 0,
        pendingCount: 0,
      }
    )
  })

  it('formats allowlisted audit metadata arrays, booleans, nulls, and empty objects safely', () => {
    assert.equal(formatAuditMetadata(null), '—')
    assert.equal(formatAuditMetadata({}), '—')
    assert.equal(formatAuditMetadata([]), '—')

    const text = formatAuditMetadata({
      wardType: 'ICU',
      quantity: 2,
      bedNumbers: ['ICU-021', 'ICU-022'],
      replayed: false,
      emptyNote: null,
    })
    assert.match(text, /wardType: ICU/)
    assert.match(text, /quantity: 2/)
    assert.match(text, /bedNumbers: ICU-021, ICU-022/)
    assert.match(text, /replayed: no/)
    assert.doesNotMatch(text, /emptyNote/)

    const nested = formatAuditMetadata({
      info: { stage: 'check' },
      list: [],
    })
    assert.match(nested, /info: \{"stage":"check"\}/)
    assert.match(nested, /list: none/)
  })
})
