export const INVITATION_ROLE_OPTIONS = [
  { value: 'TRIAGE_NURSE', label: 'Triage Nurse' },
  { value: 'DOCTOR', label: 'Doctor' },
]

export const INVITATION_EXPIRY_OPTIONS = [
  { value: 24, label: '24 hours' },
  { value: 48, label: '48 hours' },
  { value: 72, label: '72 hours' },
  { value: 168, label: '7 days' },
]

const ROLE_LABELS = {
  TRIAGE_NURSE: 'Triage Nurse',
  DOCTOR: 'Doctor',
  HOSPITAL_ADMIN: 'Hospital Admin',
}

const STATUS_META = {
  ACTIVE: {
    label: 'Active',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
  },
  USED: {
    label: 'Used',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
  },
  EXPIRED: {
    label: 'Expired',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
  },
  REVOKED: {
    label: 'Revoked',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
  },
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function formatInvitationRoleLabel(role) {
  return ROLE_LABELS[role] || 'Staff Member'
}

export function getInvitationStatusMeta(status) {
  return (
    STATUS_META[status] || {
      label: 'Unknown',
      badgeClass:
        'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    }
  )
}

export function formatInvitationExpiry(isoString) {
  if (!isoString) {
    return '—'
  }
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return String(isoString)
  }
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function validateCreateInvitationForm({
  role,
  intendedEmail,
  expiresHours,
}) {
  const errors = {}
  const allowedRoles = INVITATION_ROLE_OPTIONS.map((item) => item.value)
  if (!allowedRoles.includes(role)) {
    errors.role = 'Choose Triage Nurse or Doctor.'
  }

  const trimmedEmail =
    typeof intendedEmail === 'string' ? intendedEmail.trim().toLowerCase() : ''
  if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
    errors.intendedEmail = 'Enter a valid email address.'
  }

  const numericHours = Number(expiresHours)
  if (
    !Number.isInteger(numericHours) ||
    numericHours < 1 ||
    numericHours > 168
  ) {
    errors.expiresHours = 'Select a valid expiry duration.'
  }

  return errors
}
