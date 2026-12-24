import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildLoginCredentialsPayload,
  getAvailableModesForPortal,
  getPortalMeta,
  resolveInitialPortalState,
} from './authPortal.js'

describe('authPortal pure helpers', () => {
  it('resolves valid portal and mode query params and falls back safely', () => {
    assert.deepEqual(resolveInitialPortalState(''), {
      portal: 'user',
      mode: 'signin',
    })
    assert.deepEqual(resolveInitialPortalState('?portal=user&mode=signup'), {
      portal: 'user',
      mode: 'signup',
    })
    assert.deepEqual(resolveInitialPortalState('?portal=staff&mode=invite'), {
      portal: 'staff',
      mode: 'invite',
    })
    assert.deepEqual(resolveInitialPortalState('?portal=admin&mode=signin'), {
      portal: 'admin',
      mode: 'signin',
    })

    // Disallowed modes fall back to 'signin'
    assert.deepEqual(resolveInitialPortalState('?portal=staff&mode=signup'), {
      portal: 'staff',
      mode: 'signin',
    })
    assert.deepEqual(resolveInitialPortalState('?portal=admin&mode=signup'), {
      portal: 'admin',
      mode: 'signin',
    })
    assert.deepEqual(resolveInitialPortalState('?portal=user&mode=invite'), {
      portal: 'user',
      mode: 'signin',
    })

    // Unknown portal falls back to user/signin
    assert.deepEqual(resolveInitialPortalState('?portal=superuser&mode=signup'), {
      portal: 'user',
      mode: 'signin',
    })
  })

  it('enforces honest mode lists and City Authority / invitation notices', () => {
    assert.deepEqual(getAvailableModesForPortal('user'), ['signin', 'signup'])
    assert.deepEqual(getAvailableModesForPortal('staff'), ['signin', 'invite'])
    assert.deepEqual(getAvailableModesForPortal('admin'), ['signin', 'invite'])

    const staffMeta = getPortalMeta('staff')
    assert.match(staffMeta.inviteMessage, /single-use/i)
    assert.match(staffMeta.inviteMessage, /invitation/i)

    const adminMeta = getPortalMeta('admin')
    assert.match(adminMeta.description, /City Health Authorities/i)
    assert.match(adminMeta.inviteMessage, /single-use/i)
  })

  it('never leaks role or portal fields into login request payloads', () => {
    const payload = buildLoginCredentialsPayload({
      username: 'nurse_hosp001',
      password: 'example-password',
      role: 'HOSPITAL_ADMIN',
      portal: 'admin',
    })
    assert.deepEqual(payload, {
      username: 'nurse_hosp001',
      password: 'example-password',
    })
    assert.equal('role' in payload, false)
    assert.equal('portal' in payload, false)
  })
})
