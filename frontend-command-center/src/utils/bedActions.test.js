import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getBedActionPermissions, getBedStatusMeta } from './bedActions.js'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const FUTURE = '2026-12-20T12:10:00Z'
const PAST = '2026-12-20T11:55:00Z'

describe('getBedActionPermissions', () => {
  it('allows owner and HOSPITAL_ADMIN to release an active hold, but blocks other clinicians', () => {
    const activeHeldBed = {
      status: 'HELD',
      heldBy: 'nurse_1',
      holdExpiresAt: FUTURE,
    }

    assert.equal(
      getBedActionPermissions({
        bed: activeHeldBed,
        userRole: 'TRIAGE_NURSE',
        currentUsername: 'nurse_1',
        nowMs: NOW,
      }).canReleaseHold,
      true
    )

    assert.equal(
      getBedActionPermissions({
        bed: activeHeldBed,
        userRole: 'DOCTOR',
        currentUsername: 'doctor_1',
        nowMs: NOW,
      }).canReleaseHold,
      false
    )

    assert.equal(
      getBedActionPermissions({
        bed: activeHeldBed,
        userRole: 'HOSPITAL_ADMIN',
        currentUsername: 'admin_1',
        nowMs: NOW,
      }).canReleaseHold,
      true
    )
  })

  it('allows another bed-managing clinician to release an expired hold', () => {
    const expiredHeldBed = {
      status: 'HELD',
      heldBy: 'nurse_1',
      holdExpiresAt: PAST,
    }

    const perms = getBedActionPermissions({
      bed: expiredHeldBed,
      userRole: 'DOCTOR',
      currentUsername: 'doctor_1',
      nowMs: NOW,
    })

    assert.equal(perms.isHoldExpired, true)
    assert.equal(perms.canReleaseHold, true)
    assert.equal(perms.canHoldBed, true)
    assert.equal(perms.canAdmitBed, true)
  })

  it('restricts discharge to bed-managing roles and only on OCCUPIED beds', () => {
    const occupiedBed = { status: 'OCCUPIED', heldBy: null, holdExpiresAt: null }
    assert.equal(
      getBedActionPermissions({
        bed: occupiedBed,
        userRole: 'DOCTOR',
        currentUsername: 'doc',
        nowMs: NOW,
      }).canDischargeBed,
      true
    )
    assert.equal(
      getBedActionPermissions({
        bed: occupiedBed,
        userRole: 'PHARMACY_MANAGER',
        currentUsername: 'pharm',
        nowMs: NOW,
      }).canDischargeBed,
      false
    )
    assert.equal(
      getBedActionPermissions({
        bed: { status: 'CLEANING', heldBy: null, holdExpiresAt: null },
        userRole: 'TRIAGE_NURSE',
        currentUsername: 'nurse',
        nowMs: NOW,
      }).canDischargeBed,
      false
    )
  })

  it('restricts mark-ready to TRIAGE_NURSE and HOSPITAL_ADMIN on CLEANING beds only', () => {
    const cleaningBed = { status: 'CLEANING', heldBy: null, holdExpiresAt: null }
    assert.equal(
      getBedActionPermissions({
        bed: cleaningBed,
        userRole: 'TRIAGE_NURSE',
        currentUsername: 'nurse',
        nowMs: NOW,
      }).canMarkReadyBed,
      true
    )
    assert.equal(
      getBedActionPermissions({
        bed: cleaningBed,
        userRole: 'HOSPITAL_ADMIN',
        currentUsername: 'admin',
        nowMs: NOW,
      }).canMarkReadyBed,
      true
    )
    assert.equal(
      getBedActionPermissions({
        bed: cleaningBed,
        userRole: 'DOCTOR',
        currentUsername: 'doc',
        nowMs: NOW,
      }).canMarkReadyBed,
      false
    )
    assert.equal(
      getBedActionPermissions({
        bed: { status: 'OCCUPIED', heldBy: null, holdExpiresAt: null },
        userRole: 'TRIAGE_NURSE',
        currentUsername: 'nurse',
        nowMs: NOW,
      }).canMarkReadyBed,
      false
    )
  })

  it('blocks Hold and Admit on PENDING_CHECK beds and allows Verify Ready for admin/nurse only', () => {
    const pendingBed = { status: 'PENDING_CHECK', heldBy: null, holdExpiresAt: null }
    const statusMeta = getBedStatusMeta(pendingBed.status)
    assert.equal(statusMeta.label, 'Awaiting Readiness Check')
    assert.notEqual(statusMeta.badgeClass, getBedStatusMeta('AVAILABLE').badgeClass)
    assert.notEqual(statusMeta.badgeClass, getBedStatusMeta('CLEANING').badgeClass)

    const adminPerms = getBedActionPermissions({
      bed: pendingBed,
      userRole: 'HOSPITAL_ADMIN',
      currentUsername: 'admin_1',
      nowMs: NOW,
    })
    assert.equal(adminPerms.isPendingCheck, true)
    assert.equal(adminPerms.canHoldBed, false)
    assert.equal(adminPerms.canAdmitBed, false)
    assert.equal(adminPerms.canReleaseHold, false)
    assert.equal(adminPerms.canDischargeBed, false)
    assert.equal(adminPerms.canMarkReadyBed, true)

    const nursePerms = getBedActionPermissions({
      bed: pendingBed,
      userRole: 'TRIAGE_NURSE',
      currentUsername: 'nurse_1',
      nowMs: NOW,
    })
    assert.equal(nursePerms.canHoldBed, false)
    assert.equal(nursePerms.canAdmitBed, false)
    assert.equal(nursePerms.canMarkReadyBed, true)

    for (const role of ['DOCTOR', 'PHARMACY_MANAGER', 'CITY_AUTHORITY', 'PUBLIC_USER']) {
      const perms = getBedActionPermissions({
        bed: pendingBed,
        userRole: role,
        currentUsername: 'user_1',
        nowMs: NOW,
      })
      assert.equal(perms.canHoldBed, false, `Expected Hold false for ${role}`)
      assert.equal(perms.canAdmitBed, false, `Expected Admit false for ${role}`)
      assert.equal(perms.canMarkReadyBed, false, `Expected Verify Ready false for ${role}`)
    }
  })
})
