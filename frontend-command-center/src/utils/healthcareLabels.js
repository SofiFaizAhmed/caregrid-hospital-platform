const ROLE_LABELS = {
  HOSPITAL_ADMIN: 'Hospital Administrator',
  TRIAGE_NURSE: 'Triage Nurse',
  DOCTOR: 'Doctor',
  PHARMACY_MANAGER: 'Pharmacy Manager',
  CITY_AUTHORITY: 'City Health Authority',
  PUBLIC_USER: 'Public Account',
  SUPERUSER: 'System Administrator',
  CLI_OPERATOR: 'CareGrid Operator',
  OPERATOR: 'CareGrid Operator',
  ANONYMOUS: 'System',
}

const BED_STATUS_LABELS = {
  AVAILABLE: 'Available',
  HELD: 'Reserved',
  OCCUPIED: 'Occupied',
  CLEANING: 'Cleaning / Maintenance',
  PENDING_CHECK: 'Awaiting Readiness Check',
}

const OPD_STATUS_LABELS = {
  WAITING: 'Waiting',
  CALLED: 'Called',
  TEMPORARILY_UNAVAILABLE: 'Temporarily Away',
  IN_CONSULTATION: 'In Consultation',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

const AUDIT_ACTION_LABELS = {
  LOGIN_SUCCESS: 'Signed In',
  LOGIN_FAILED: 'Sign-In Failed',
  ACCESS_DENIED: 'Access Blocked',
  BED_HELD: 'Bed Reserved',
  BED_HOLD_RELEASED: 'Reservation Released',
  PATIENT_ADMITTED: 'Patient Admitted',
  BED_DISCHARGED: 'Bed Discharged',
  BED_MARKED_READY: 'Bed Verified Ready',
  OPD_QUEUE_CREATED: 'Department Created',
  OPD_QUEUE_UPDATED: 'Department Updated',
  OPD_TOKEN_ISSUED: 'OPD Token Issued',
  OPD_TOKEN_CALLED: 'OPD Token Called',
  OPD_TOKEN_UPDATED: 'OPD Token Updated',
  PUBLIC_PORTAL_PAUSED: 'Public Feed Paused',
  PUBLIC_PORTAL_RESUMED: 'Public Feed Resumed',
  ADMIN_RECORD_CHANGED: 'Record Updated',
  ADMIN_RECORD_DELETED: 'Record Removed',
  USER_SIGNED_UP: 'Public Account Created',
  BEDS_ADDED: 'Beds Added',
  HOSPITAL_PROFILE_UPDATED: 'Hospital Details Updated',
  STAFF_INVITATION_CREATED: 'Invitation Created',
  STAFF_INVITATION_REVOKED: 'Invitation Revoked',
  STAFF_INVITATION_REDEEMED: 'Invitation Accepted',
}

const AUDIT_OUTCOME_LABELS = {
  SUCCESS: 'Completed',
  DENIED: 'Blocked',
  FAILED: 'Failed',
}

const TARGET_TYPE_LABELS = {
  BED: 'Bed',
  WARD: 'Ward',
  HOSPITAL: 'Hospital',
  OPD_QUEUE: 'Department',
  OPD_TOKEN: 'OPD Token',
  ADMISSION: 'Admission',
  USER: 'Account',
  STAFF_INVITATION: 'Invitation',
}

function humanizeEnumFallback(value, fallback) {
  if (!value || typeof value !== 'string') {
    return fallback
  }
  return value
    .trim()
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export function formatRoleLabel(role) {
  if (!role) {
    return 'CareGrid Member'
  }
  return ROLE_LABELS[role] || humanizeEnumFallback(role, 'CareGrid Member')
}

export function formatBedStatusLabel(status) {
  if (!status) {
    return 'Unknown'
  }
  return BED_STATUS_LABELS[status] || 'Unknown'
}

export function formatOpdStatusLabel(status) {
  if (!status) {
    return 'Unknown'
  }
  return OPD_STATUS_LABELS[status] || 'Unknown'
}

export function formatAuditActionLabel(action) {
  if (!action) {
    return 'Activity'
  }
  return AUDIT_ACTION_LABELS[action] || humanizeEnumFallback(action, 'Activity')
}

export function formatAuditOutcomeLabel(outcome) {
  if (!outcome) {
    return 'Recorded'
  }
  return AUDIT_OUTCOME_LABELS[outcome] || 'Recorded'
}

export function formatTargetTypeLabel(targetType) {
  if (!targetType) {
    return '—'
  }
  return TARGET_TYPE_LABELS[targetType] || humanizeEnumFallback(targetType, '—')
}
