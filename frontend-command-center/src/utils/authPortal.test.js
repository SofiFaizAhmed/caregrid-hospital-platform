import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as authPortal from './authPortal.js'
import {
  GUEST_LINKS,
  buildInviteRedemptionPayload,
  buildLoginCredentialsPayload,
  createInitialPortalFormState,
  getAvailableModesForPortal,
  getNextPortalTabId,
  getPortalMeta,
  resetFormForContextChange,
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

  it('enforces honest mode lists and calm invitation copy', () => {
    assert.deepEqual(getAvailableModesForPortal('user'), ['signin', 'signup'])
    assert.deepEqual(getAvailableModesForPortal('staff'), ['signin', 'invite'])
    assert.deepEqual(getAvailableModesForPortal('admin'), ['signin', 'invite'])

    const staffMeta = getPortalMeta('staff')
    assert.match(staffMeta.inviteMessage, /hospital administrator/i)
    assert.match(staffMeta.inviteMessage, /invitation/i)
    assert.doesNotMatch(staffMeta.inviteMessage, /server|endpoint|rbac|jwt/i)

    const adminMeta = getPortalMeta('admin')
    assert.match(adminMeta.description, /City Health Authorities/i)
    assert.match(adminMeta.inviteMessage, /invitation/i)
    assert.doesNotMatch(adminMeta.inviteMessage, /server|endpoint|rbac|jwt/i)
  })

  it('builds strictly 5-field invitation redemption payloads without role or hospitalCode', () => {
    const payload = buildInviteRedemptionPayload({
      invitationCode: '  abc123code  ',
      email: '  Nurse.One@CareGrid.DEMO ',
      verificationCode: ' 654321 ',
      username: '  new_nurse  ',
      password: 'Strong-Password-9!',
      role: 'HOSPITAL_ADMIN',
      hospitalCode: 'hosp-002',
    })
    assert.deepEqual(payload, {
      invitationCode: 'abc123code',
      email: 'nurse.one@caregrid.demo',
      verificationCode: '654321',
      username: 'new_nurse',
      password: 'Strong-Password-9!',
    })
    assert.equal('role' in payload, false)
    assert.equal('hospitalCode' in payload, false)
  })

  it('clears invitation fields, Step 2 state, passwords, and errors on portal and mode switch', () => {
    const dirtyInvite = {
      ...createInitialPortalFormState({ portal: 'staff', mode: 'invite' }),
      resetSeq: 3,
      inviteStep: 2,
      inviteCode: 'secret-invite-code',
      inviteEmail: 'nurse@caregrid.demo',
      inviteVerificationCode: '123456',
      inviteUsername: 'pending_nurse',
      invitePassword: 'typed-invite-password',
      invitePasswordConfirm: 'typed-invite-password',
      inviteError: 'Verification failed',
      inviteNotice: 'Code sent',
    }

    const afterModeSwitch = resetFormForContextChange(dirtyInvite, {
      nextPortal: 'staff',
      nextMode: 'signin',
    })
    assert.equal(afterModeSwitch.inviteStep, 1)
    assert.equal(afterModeSwitch.inviteCode, '')
    assert.equal(afterModeSwitch.inviteEmail, '')
    assert.equal(afterModeSwitch.inviteVerificationCode, '')
    assert.equal(afterModeSwitch.inviteUsername, '')
    assert.equal(afterModeSwitch.invitePassword, '')
    assert.equal(afterModeSwitch.invitePasswordConfirm, '')
    assert.equal(afterModeSwitch.inviteError, null)
    assert.equal(afterModeSwitch.inviteNotice, null)
    assert.equal(afterModeSwitch.resetSeq, 4)

    const afterPortalSwitch = resetFormForContextChange(dirtyInvite, {
      nextPortal: 'admin',
      nextMode: 'signin',
    })
    assert.equal(afterPortalSwitch.inviteStep, 1)
    assert.equal(afterPortalSwitch.inviteCode, '')
    assert.equal(afterPortalSwitch.inviteEmail, '')
    assert.equal(afterPortalSwitch.inviteVerificationCode, '')
    assert.equal(afterPortalSwitch.inviteUsername, '')
    assert.equal(afterPortalSwitch.invitePassword, '')
    assert.equal(afterPortalSwitch.invitePasswordConfirm, '')
    assert.equal(afterPortalSwitch.inviteError, null)
    assert.equal(afterPortalSwitch.inviteNotice, null)
    assert.equal(afterPortalSwitch.resetSeq, 4)
  })

  it('never exports hardcoded dev accounts or quick-fill credentials', () => {
    assert.equal('PORTAL_DEV_ACCOUNTS' in authPortal, false)
    assert.equal('LOCAL_DEV_DEFAULT_PASSWORD' in authPortal, false)
  })

  it('provides clean guest links targeting the city selector and OPD tracker', () => {
    assert.deepEqual(GUEST_LINKS, {
      browseHospitals: '/hospitals#city-selector',
      trackOpdToken: '/hospitals#opd-tracker-heading',
    })
  })

  it('supports WAI-ARIA tablist keyboard navigation with wrapping', () => {
    assert.equal(getNextPortalTabId('user', 'ArrowRight'), 'staff')
    assert.equal(getNextPortalTabId('staff', 'ArrowRight'), 'admin')
    assert.equal(getNextPortalTabId('admin', 'ArrowRight'), 'user')

    assert.equal(getNextPortalTabId('user', 'ArrowLeft'), 'admin')
    assert.equal(getNextPortalTabId('admin', 'ArrowLeft'), 'staff')
    assert.equal(getNextPortalTabId('staff', 'ArrowLeft'), 'user')

    assert.equal(getNextPortalTabId('staff', 'Home'), 'user')
    assert.equal(getNextPortalTabId('user', 'End'), 'admin')
    assert.equal(getNextPortalTabId('user', 'Enter'), null)
  })

  it('clears credentials, passwords, visibility key, and errors on portal switch', () => {
    const dirty = {
      ...createInitialPortalFormState({ portal: 'user', mode: 'signup' }),
      resetSeq: 2,
      loginUsername: 'example_user',
      loginPassword: 'example-login-secret',
      loginValidationError: 'Old login error',
      loginNotice: 'Old notice',
      signupUsername: 'new_user',
      signupCity: 'New Delhi',
      signupPassword: 'example-signup-secret',
      signupPasswordConfirm: 'example-signup-secret',
      signupError: 'Passwords do not match.',
    }

    const afterPortalSwitch = resetFormForContextChange(dirty, {
      nextPortal: 'staff',
      nextMode: 'signin',
    })

    assert.equal(afterPortalSwitch.contextKey, 'staff:signin')
    assert.equal(afterPortalSwitch.resetSeq, 3)
    assert.equal(afterPortalSwitch.loginUsername, '')
    assert.equal(afterPortalSwitch.loginPassword, '')
    assert.equal(afterPortalSwitch.loginValidationError, null)
    assert.equal(afterPortalSwitch.loginNotice, null)
    assert.equal(afterPortalSwitch.signupUsername, '')
    assert.equal(afterPortalSwitch.signupCity, '')
    assert.equal(afterPortalSwitch.signupPassword, '')
    assert.equal(afterPortalSwitch.signupPasswordConfirm, '')
    assert.equal(afterPortalSwitch.signupError, null)
  })

  it('clears passwords, confirmation, visibility key, and stale errors on mode switch', () => {
    const dirty = {
      ...createInitialPortalFormState({ portal: 'user', mode: 'signin' }),
      resetSeq: 1,
      loginUsername: 'example_user',
      loginPassword: 'example-login-secret',
      loginValidationError: 'Missing details',
      loginNotice: 'Account ready',
      signupPassword: 'example-signup-secret',
      signupPasswordConfirm: 'example-signup-secret',
      signupError: 'Old signup error',
    }

    const afterModeSwitch = resetFormForContextChange(dirty, {
      nextPortal: 'user',
      nextMode: 'signup',
    })

    assert.equal(afterModeSwitch.contextKey, 'user:signup')
    assert.equal(afterModeSwitch.resetSeq, 2)
    assert.equal(afterModeSwitch.loginPassword, '')
    assert.equal(afterModeSwitch.loginValidationError, null)
    assert.equal(afterModeSwitch.loginNotice, null)
    assert.equal(afterModeSwitch.signupPassword, '')
    assert.equal(afterModeSwitch.signupPasswordConfirm, '')
    assert.equal(afterModeSwitch.signupError, null)
  })

  it('leaves form state untouched when contextKey has not changed', () => {
    const current = {
      ...createInitialPortalFormState({ portal: 'staff', mode: 'signin' }),
      loginUsername: 'staff_member',
      loginPassword: 'typed-password',
    }
    const result = resetFormForContextChange(current, {
      nextPortal: 'staff',
      nextMode: 'signin',
    })
    assert.equal(result, current)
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
