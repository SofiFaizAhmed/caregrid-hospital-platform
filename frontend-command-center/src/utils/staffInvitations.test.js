import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  INVITATION_ROLE_OPTIONS,
  formatInvitationRoleLabel,
  getInvitationStatusMeta,
  validateCreateInvitationForm,
} from './staffInvitations.js'

describe('staffInvitations pure helpers', () => {
  it('exposes only Triage Nurse and Doctor roles for hospital admin creation', () => {
    assert.deepEqual(
      INVITATION_ROLE_OPTIONS.map((item) => item.value),
      ['TRIAGE_NURSE', 'DOCTOR']
    )
  })

  it('formats plain healthcare role labels and status badges safely', () => {
    assert.equal(formatInvitationRoleLabel('TRIAGE_NURSE'), 'Triage Nurse')
    assert.equal(formatInvitationRoleLabel('DOCTOR'), 'Doctor')
    assert.equal(formatInvitationRoleLabel('HOSPITAL_ADMIN'), 'Hospital Admin')
    assert.equal(formatInvitationRoleLabel('UNKNOWN_ROLE'), 'Staff Member')

    assert.equal(getInvitationStatusMeta('ACTIVE').label, 'Active')
    assert.equal(getInvitationStatusMeta('USED').label, 'Used')
    assert.equal(getInvitationStatusMeta('EXPIRED').label, 'Expired')
    assert.equal(getInvitationStatusMeta('REVOKED').label, 'Revoked')
    assert.equal(getInvitationStatusMeta('OTHER').label, 'Unknown')
  })

  it('validates create-invitation inputs strictly', () => {
    assert.deepEqual(
      validateCreateInvitationForm({
        role: 'TRIAGE_NURSE',
        intendedEmail: 'nurse@caregrid.demo',
        expiresHours: 48,
      }),
      {}
    )

    const invalid = validateCreateInvitationForm({
      role: 'HOSPITAL_ADMIN',
      intendedEmail: 'not-an-email',
      expiresHours: 200,
    })
    assert.ok(invalid.role)
    assert.ok(invalid.intendedEmail)
    assert.ok(invalid.expiresHours)
  })
})
