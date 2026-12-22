import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canRoleAccessRoute,
  getDefaultRouteForRole,
  PUBLIC_ROLE,
} from './roleRouting.js'

const ALL_STAFF_ROLES = [
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
  'PHARMACY_MANAGER',
  'CITY_AUTHORITY',
]

describe('roleRouting helpers', () => {
  it('routes PUBLIC_USER to /home and blocks staff dashboard', () => {
    assert.equal(getDefaultRouteForRole(PUBLIC_ROLE), '/home')
    assert.equal(canRoleAccessRoute(PUBLIC_ROLE, 'public'), true)
    assert.equal(canRoleAccessRoute(PUBLIC_ROLE, 'staff'), false)
  })

  it('routes all 5 staff roles to /dashboard and blocks public /home', () => {
    for (const role of ALL_STAFF_ROLES) {
      assert.equal(getDefaultRouteForRole(role), '/dashboard', `role=${role}`)
      assert.equal(canRoleAccessRoute(role, 'staff'), true, `staff=${role}`)
      assert.equal(canRoleAccessRoute(role, 'public'), false, `public=${role}`)
    }
  })

  it('fails closed to /login for missing, null, or unrecognized roles', () => {
    for (const invalid of [null, undefined, '', 'UNKNOWN_ROLE', 'ADMIN']) {
      assert.equal(getDefaultRouteForRole(invalid), '/login')
      assert.equal(canRoleAccessRoute(invalid, 'public'), false)
      assert.equal(canRoleAccessRoute(invalid, 'staff'), false)
    }
    assert.equal(canRoleAccessRoute(PUBLIC_ROLE, 'unknown-area'), false)
  })
})
