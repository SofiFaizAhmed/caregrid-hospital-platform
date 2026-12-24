import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BED_STATUS_FILTER_PILLS, filterBeds } from './bedFilters.js'

const SAMPLE_BEDS = [
  { id: '1', bedNumber: 'ICU-001', wardType: 'ICU', wardName: 'ICU Ward', status: 'AVAILABLE' },
  { id: '2', bedNumber: 'ICU-002', wardType: 'ICU', wardName: 'ICU Ward', status: 'OCCUPIED' },
  { id: '3', bedNumber: 'HDU-001', wardType: 'HDU', wardName: 'HDU Ward', status: 'HELD' },
  { id: '4', bedNumber: 'GEN-010', wardType: 'GENERAL', wardName: 'General Ward', status: 'PENDING_CHECK' },
  { id: '5', bedNumber: 'GEN-011', wardType: 'GENERAL', wardName: 'General Ward', status: 'CLEANING' },
]

describe('bedFilters pure helpers', () => {
  it('exposes the 6 calm status filter pills in clear order', () => {
    assert.deepEqual(
      BED_STATUS_FILTER_PILLS.map((pill) => pill.label),
      ['All', 'Available', 'Occupied', 'Reserved', 'Awaiting Check', 'Cleaning / Maintenance']
    )
  })

  it('filters by ward, status, and case-insensitive bed or ward search', () => {
    assert.equal(filterBeds(SAMPLE_BEDS).length, 5)
    assert.deepEqual(
      filterBeds(SAMPLE_BEDS, { wardFilter: 'ICU' }).map((b) => b.id),
      ['1', '2']
    )
    assert.deepEqual(
      filterBeds(SAMPLE_BEDS, { statusFilter: 'PENDING_CHECK' }).map((b) => b.id),
      ['4']
    )
    assert.deepEqual(
      filterBeds(SAMPLE_BEDS, { statusFilter: 'CLEANING' }).map((b) => b.id),
      ['5']
    )
    assert.deepEqual(
      filterBeds(SAMPLE_BEDS, { searchQuery: '  icu-002 ' }).map((b) => b.id),
      ['2']
    )
    assert.deepEqual(
      filterBeds(SAMPLE_BEDS, { wardFilter: 'GENERAL', searchQuery: 'general' }).map((b) => b.id),
      ['4', '5']
    )
    assert.deepEqual(filterBeds(SAMPLE_BEDS, { wardFilter: 'ICU', statusFilter: 'CLEANING' }), [])
    assert.deepEqual(filterBeds(null), [])
  })
})
