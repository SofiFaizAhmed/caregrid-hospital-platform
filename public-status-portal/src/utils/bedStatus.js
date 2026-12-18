/**
 * Shared occupancy & hospital load status helpers.
 * Keeps threshold rules identical across SummaryBar, HospitalCard, and live updates.
 */

export const HIGH_LOAD_THRESHOLD = 75
export const CRITICAL_THRESHOLD = 85

export function calculateOccupancyPct(available, total) {
  const safeAvailable = Number(available ?? 0)
  const safeTotal = Number(total ?? 0)

  if (safeTotal <= 0) {
    return 0
  }

  const occupied = Math.max(0, safeTotal - safeAvailable)
  const rawPct = Math.round((occupied / safeTotal) * 100)
  return Math.min(100, Math.max(0, rawPct))
}

export function getOccupancyTier(occupancyPct, total) {
  if (Number(total ?? 0) <= 0) {
    return 'NO_DATA'
  }

  if (occupancyPct > CRITICAL_THRESHOLD) {
    return 'DIVERSION'
  }

  if (occupancyPct >= HIGH_LOAD_THRESHOLD) {
    return 'HIGH_LOAD'
  }

  return 'NORMAL'
}

export function deriveHospitalStatus(icuBeds) {
  const available = Number(icuBeds?.available ?? 0)
  const total = Number(icuBeds?.total ?? 0)

  if (total <= 0 || available <= 0) {
    return 'DIVERSION'
  }

  const occupancyPct = calculateOccupancyPct(available, total)
  return getOccupancyTier(occupancyPct, total)
}
