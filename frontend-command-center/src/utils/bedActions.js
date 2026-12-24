import { formatBedStatusLabel } from './healthcareLabels.js'

export const BED_MANAGEMENT_ROLES = new Set([
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
])

export const BED_READY_ROLES = new Set(['TRIAGE_NURSE', 'HOSPITAL_ADMIN'])

export const BED_STATUS_META = {
  AVAILABLE: {
    label: formatBedStatusLabel('AVAILABLE'),
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    dotClass: 'bg-success',
  },
  HELD: {
    label: formatBedStatusLabel('HELD'),
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
  },
  OCCUPIED: {
    label: formatBedStatusLabel('OCCUPIED'),
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    dotClass: 'bg-danger',
  },
  CLEANING: {
    label: formatBedStatusLabel('CLEANING'),
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    dotClass: 'bg-secondary',
  },
  PENDING_CHECK: {
    label: formatBedStatusLabel('PENDING_CHECK'),
    badgeClass:
      'bg-info-subtle text-info-emphasis border border-info-subtle',
    dotClass: 'bg-info',
  },
}

const UNKNOWN_BED_STATUS_META = {
  label: 'Unknown',
  badgeClass:
    'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
  dotClass: 'bg-secondary',
}

export function getBedStatusMeta(status) {
  return BED_STATUS_META[status] || UNKNOWN_BED_STATUS_META
}

/**
 * Compute pure role- and hold-aware action visibility for a single hospital bed.
 * Server-side RBAC remains authoritative; this only drives button visibility.
 */
export function getBedActionPermissions({
  bed,
  userRole,
  currentUsername,
  nowMs = Date.now(),
}) {
  const canManageBeds = BED_MANAGEMENT_ROLES.has(userRole)
  const canConfirmReady = BED_READY_ROLES.has(userRole)

  const isPendingCheck = bed.status === 'PENDING_CHECK'
  const isHeld = bed.status === 'HELD'
  const expiresMs = bed.holdExpiresAt
    ? new Date(bed.holdExpiresAt).getTime()
    : 0
  const remainingMs = isHeld ? expiresMs - nowMs : 0
  const isHoldExpired = isHeld && (!bed.holdExpiresAt || remainingMs <= 0)
  const isHeldByCaller =
    isHeld && !isHoldExpired && bed.heldBy === currentUsername
  const isHospitalAdmin = userRole === 'HOSPITAL_ADMIN'

  return {
    isPendingCheck,
    isHeld,
    isHoldExpired,
    isHeldByCaller,
    remainingMs,
    canHoldBed:
      canManageBeds &&
      !isPendingCheck &&
      (bed.status === 'AVAILABLE' || isHoldExpired),
    canAdmitBed:
      canManageBeds &&
      !isPendingCheck &&
      (bed.status === 'AVAILABLE' || isHeldByCaller || isHoldExpired),
    canReleaseHold:
      canManageBeds &&
      isHeld &&
      (isHeldByCaller || isHospitalAdmin || isHoldExpired),
    canDischargeBed: canManageBeds && bed.status === 'OCCUPIED',
    canMarkReadyBed:
      canConfirmReady &&
      (bed.status === 'CLEANING' || bed.status === 'PENDING_CHECK'),
  }
}
