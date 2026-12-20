export const BED_MANAGEMENT_ROLES = new Set([
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
])

export const BED_READY_ROLES = new Set(['TRIAGE_NURSE', 'HOSPITAL_ADMIN'])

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
    isHeld,
    isHoldExpired,
    isHeldByCaller,
    remainingMs,
    canHoldBed:
      canManageBeds && (bed.status === 'AVAILABLE' || isHoldExpired),
    canAdmitBed:
      canManageBeds &&
      (bed.status === 'AVAILABLE' || isHeldByCaller || isHoldExpired),
    canReleaseHold:
      canManageBeds &&
      isHeld &&
      (isHeldByCaller || isHospitalAdmin || isHoldExpired),
    canDischargeBed: canManageBeds && bed.status === 'OCCUPIED',
    canMarkReadyBed: canConfirmReady && bed.status === 'CLEANING',
  }
}
