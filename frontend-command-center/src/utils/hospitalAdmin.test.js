import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildHospitalProfilePatch,
  getQueueUnresolvedCount,
  validateDepartmentRename,
  validateHospitalProfileForm,
  validateNewDepartmentForm,
} from './hospitalAdmin.js'

describe('hospitalAdmin pure helpers', () => {
  it('validates editable hospital profile fields strictly', () => {
    for (const wait of [0, 25, 1440, '0', '25', '1440']) {
      const ok = validateHospitalProfileForm({
        name: '  City General  ',
        area: '  Central  ',
        city: '  New   Delhi  ',
        avgOpdWaitMins: wait,
      })
      assert.equal(ok.valid, true, `Expected valid for wait=${JSON.stringify(wait)}`)
      assert.equal(ok.cleaned.name, 'City General')
      assert.equal(ok.cleaned.area, 'Central')
      assert.equal(ok.cleaned.city, 'New Delhi')
      assert.equal(ok.cleaned.avgOpdWaitMins, Number(wait))
    }

    const blankRes = validateHospitalProfileForm({
      name: '   ',
      area: '',
      city: '  ',
      avgOpdWaitMins: 15,
    })
    assert.equal(blankRes.valid, false)
    assert.ok(blankRes.errors.name)
    assert.ok(blankRes.errors.area)
    assert.ok(blankRes.errors.city)

    for (const badWait of [-1, 1441, 12.5, '12.5', 'abc', '', true, false, null]) {
      const res = validateHospitalProfileForm({
        name: 'City General',
        area: 'Central',
        city: 'New Delhi',
        avgOpdWaitMins: badWait,
      })
      assert.equal(res.valid, false, `Expected invalid for wait=${JSON.stringify(badWait)}`)
      assert.ok(res.errors.avgOpdWaitMins)
    }
  })

  it('builds minimal allowlisted profile patch and never sends protected/read-only fields', () => {
    const original = {
      code: 'hosp-001',
      name: 'City General Hospital',
      area: 'Central District',
      city: 'New Delhi',
      emergencyPhone: '+91-11-2300-1001',
      avgOpdWaitMins: 22,
      isActive: true,
      publicStatusPaused: false,
    }

    // No-op when values match (even with extra whitespace)
    assert.deepEqual(
      buildHospitalProfilePatch(original, {
        name: '  City   General Hospital ',
        area: 'Central District',
        city: ' New   Delhi ',
        avgOpdWaitMins: '22',
        emergencyPhone: '+91-99-9999-9999',
        code: 'hosp-hack',
        isActive: false,
        publicStatusPaused: true,
      }),
      {}
    )

    // Only changed allowlisted fields emitted
    const patch = buildHospitalProfilePatch(original, {
      name: 'City General Hospital',
      area: '  Midtown   District ',
      city: '  Navi   Mumbai ',
      avgOpdWaitMins: '30',
      emergencyPhone: '+91-22-0000-0000',
      code: 'hosp-hack',
      isActive: false,
      publicStatusPaused: true,
    })
    assert.deepEqual(patch, {
      area: 'Midtown District',
      city: 'Navi Mumbai',
      avgOpdWaitMins: 30,
    })
    assert.equal('emergencyPhone' in patch, false)
    assert.equal('code' in patch, false)
    assert.equal('isActive' in patch, false)
    assert.equal('publicStatusPaused' in patch, false)
  })

  it('validates new department form and rename inputs', () => {
    const ok = validateNewDepartmentForm({
      code: '  ped-opd ',
      name: '  Pediatrics   OPD ',
    })
    assert.equal(ok.valid, true)
    assert.equal(ok.cleaned.code, 'PED-OPD')
    assert.equal(ok.cleaned.name, 'Pediatrics OPD')

    assert.equal(validateNewDepartmentForm({ code: '', name: 'ENT OPD' }).valid, false)
    assert.equal(validateNewDepartmentForm({ code: 'BAD CODE!', name: 'ENT OPD' }).valid, false)
    assert.equal(validateNewDepartmentForm({ code: 'ENT-OPD', name: '  ' }).valid, false)

    assert.deepEqual(validateDepartmentRename('  General   Medicine OPD '), {
      valid: true,
      value: 'General Medicine OPD',
      error: null,
    })
    assert.equal(validateDepartmentRename('   ').valid, false)
  })

  it('sums today unresolved queue tokens safely', () => {
    assert.equal(
      getQueueUnresolvedCount({
        waitingCount: 2,
        calledCount: 1,
        inConsultationCount: 1,
        temporarilyUnavailableCount: 1,
      }),
      5
    )
    assert.equal(getQueueUnresolvedCount(null), 0)
    assert.equal(
      getQueueUnresolvedCount({
        waitingCount: -1,
        calledCount: undefined,
        inConsultationCount: 0,
        temporarilyUnavailableCount: 0,
      }),
      0
    )
  })
})
