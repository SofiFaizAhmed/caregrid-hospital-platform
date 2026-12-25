import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DIALOG_OUTDATED_WARNING,
  formatRefreshTimestamps,
  isDialogTargetOutdated,
  shouldRunQuietRefresh,
} from './quietRefresh.js'

describe('quietRefresh pure helpers', () => {
  it('runs only when authenticated, visible, matching tab, scoped, and idle', () => {
    const base = {
      isAuthenticated: true,
      isVisible: true,
      activeTab: 'beds',
      targetTab: 'beds',
      hasScope: true,
      isInFlight: false,
    }
    assert.equal(shouldRunQuietRefresh(base), true)
    assert.equal(shouldRunQuietRefresh({ ...base, isVisible: false }), false)
    assert.equal(shouldRunQuietRefresh({ ...base, isAuthenticated: false }), false)
    assert.equal(shouldRunQuietRefresh({ ...base, hasScope: false }), false)
    assert.equal(shouldRunQuietRefresh({ ...base, activeTab: 'opd' }), false)
    assert.equal(shouldRunQuietRefresh({ ...base, isInFlight: true }), false)
  })

  it('detects when an open dialog target bed changed version, status, or disappeared', () => {
    const beds = [
      { id: 'b-1', bedNumber: 'ICU-001', version: 2, status: 'AVAILABLE' },
      { id: 'b-2', bedNumber: 'ICU-002', version: 4, status: 'OCCUPIED' },
    ]

    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-1', version: 2, status: 'AVAILABLE' },
        beds
      ),
      false
    )
    // Version changed
    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-1', version: 1, status: 'AVAILABLE' },
        beds
      ),
      true
    )
    // Status changed
    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-1', version: 2, status: 'HELD' },
        beds
      ),
      true
    )
    // Bed disappeared
    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-missing', version: 1, status: 'AVAILABLE' },
        beds
      ),
      true
    )
    // DischargeConfirmModal snapshot uses expectedBedVersion
    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-2', expectedBedVersion: 3, status: 'OCCUPIED' },
        beds
      ),
      true
    )
    assert.equal(
      isDialogTargetOutdated(
        { bedId: 'b-2', expectedBedVersion: 4, status: 'OCCUPIED' },
        beds
      ),
      false
    )
    assert.equal(isDialogTargetOutdated(null, beds), false)
    assert.match(DIALOG_OUTDATED_WARNING, /changed in another session/i)
  })

  it('formats lastCheckedAt separately and never invents a server timestamp', () => {
    const missingServer = formatRefreshTimestamps({
      lastCheckedAt: '2026-12-25T17:00:00Z',
      lastServerUpdatedAt: null,
    })
    assert.ok(missingServer.lastCheckedLabel)
    assert.equal(missingServer.lastUpdatedLabel, null)

    const withBoth = formatRefreshTimestamps({
      lastCheckedAt: '2026-12-25T17:05:00Z',
      lastServerUpdatedAt: '2026-12-24T15:40:40Z',
    })
    assert.ok(withBoth.lastCheckedLabel)
    assert.ok(withBoth.lastUpdatedLabel)
    assert.notEqual(withBoth.lastCheckedLabel, withBoth.lastUpdatedLabel)

    const invalid = formatRefreshTimestamps({
      lastCheckedAt: 'not-a-date',
      lastServerUpdatedAt: '',
    })
    assert.equal(invalid.lastCheckedLabel, null)
    assert.equal(invalid.lastUpdatedLabel, null)
  })
})
