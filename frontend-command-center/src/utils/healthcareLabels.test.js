import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatAuditActionLabel,
  formatAuditOutcomeLabel,
  formatBedStatusLabel,
  formatOpdStatusLabel,
  formatRoleLabel,
  formatTargetTypeLabel,
} from './healthcareLabels.js'

describe('healthcareLabels plain formatters', () => {
  it('formats roles into plain healthcare wording', () => {
    assert.equal(formatRoleLabel('HOSPITAL_ADMIN'), 'Hospital Administrator')
    assert.equal(formatRoleLabel('TRIAGE_NURSE'), 'Triage Nurse')
    assert.equal(formatRoleLabel('DOCTOR'), 'Doctor')
    assert.equal(formatRoleLabel('CITY_AUTHORITY'), 'City Health Authority')
    assert.equal(formatRoleLabel('PUBLIC_USER'), 'Public Account')
    assert.equal(formatRoleLabel(''), 'CareGrid Member')
  })

  it('formats bed and OPD statuses calmly without raw enums', () => {
    assert.equal(formatBedStatusLabel('PENDING_CHECK'), 'Awaiting Readiness Check')
    assert.equal(formatBedStatusLabel('HELD'), 'Reserved')
    assert.equal(formatBedStatusLabel('CLEANING'), 'Cleaning / Maintenance')
    assert.equal(formatBedStatusLabel('AVAILABLE'), 'Available')
    assert.equal(formatBedStatusLabel('OCCUPIED'), 'Occupied')
    assert.equal(formatBedStatusLabel('OTHER'), 'Unknown')

    assert.equal(formatOpdStatusLabel('TEMPORARILY_UNAVAILABLE'), 'Temporarily Away')
    assert.equal(formatOpdStatusLabel('IN_CONSULTATION'), 'In Consultation')
    assert.equal(formatOpdStatusLabel('WAITING'), 'Waiting')
    assert.equal(formatOpdStatusLabel('OTHER'), 'Unknown')
  })

  it('formats audit actions, outcomes, and target types cleanly', () => {
    assert.equal(formatAuditActionLabel('BED_HELD'), 'Bed Reserved')
    assert.equal(formatAuditActionLabel('STAFF_INVITATION_CREATED'), 'Invitation Created')
    assert.equal(formatAuditActionLabel('STAFF_INVITATION_REDEEMED'), 'Invitation Accepted')
    assert.equal(formatAuditActionLabel('CUSTOM_EVENT'), 'Custom Event')

    assert.equal(formatAuditOutcomeLabel('SUCCESS'), 'Completed')
    assert.equal(formatAuditOutcomeLabel('DENIED'), 'Blocked')
    assert.equal(formatAuditOutcomeLabel('FAILED'), 'Failed')

    assert.equal(formatTargetTypeLabel('STAFF_INVITATION'), 'Invitation')
    assert.equal(formatTargetTypeLabel('OPD_QUEUE'), 'Department')
    assert.equal(formatTargetTypeLabel(''), '—')
  })
})
