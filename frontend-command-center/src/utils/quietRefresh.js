export const QUIET_REFRESH_INTERVAL_MS = 15_000

export const DIALOG_OUTDATED_WARNING =
  'This bed changed in another session. Close this dialog and review the latest status before continuing.'

export const DIALOG_STALE_WARNING =
  'Bed data could not be refreshed and may be outdated. Refresh bed data before continuing.'

export function getDialogBlockState({
  snapshot,
  currentBeds = [],
  isStale = false,
} = {}) {
  const isOutdated = isDialogTargetOutdated(snapshot, currentBeds)
  if (isOutdated) {
    return {
      isOutdated: true,
      isBlocked: true,
      reason: 'outdated',
      message: DIALOG_OUTDATED_WARNING,
    }
  }
  if (isStale) {
    return {
      isOutdated: false,
      isBlocked: true,
      reason: 'stale',
      message: DIALOG_STALE_WARNING,
    }
  }
  return {
    isOutdated: false,
    isBlocked: false,
    reason: null,
    message: null,
  }
}

export function shouldRunQuietRefresh({
  isAuthenticated = false,
  isVisible = false,
  activeTab = '',
  targetTab = '',
  hasScope = false,
  isInFlight = false,
} = {}) {
  return Boolean(
    isAuthenticated &&
      isVisible &&
      hasScope &&
      activeTab &&
      targetTab &&
      activeTab === targetTab &&
      !isInFlight
  )
}

export function isDialogTargetOutdated(snapshot, currentBeds = []) {
  if (!snapshot || !snapshot.bedId) {
    return false
  }
  const beds = Array.isArray(currentBeds) ? currentBeds : []
  const current = beds.find((bed) => bed && bed.id === snapshot.bedId)
  if (!current) {
    return true
  }

  const expectedVersion =
    snapshot.expectedBedVersion !== undefined
      ? snapshot.expectedBedVersion
      : snapshot.version
  if (
    expectedVersion !== undefined &&
    expectedVersion !== null &&
    current.version !== expectedVersion
  ) {
    return true
  }

  if (snapshot.status && current.status !== snapshot.status) {
    return true
  }

  return false
}

function formatSingleTimestamp(isoString) {
  if (!isoString || typeof isoString !== 'string') {
    return null
  }
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })
}

/**
 * Keep client check time (lastCheckedAt) strictly distinct from server
 * mutation time (lastServerUpdatedAt); never invent a server timestamp.
 */
export function formatRefreshTimestamps({
  lastCheckedAt = null,
  lastServerUpdatedAt = null,
} = {}) {
  return {
    lastCheckedLabel: formatSingleTimestamp(lastCheckedAt),
    lastUpdatedLabel: formatSingleTimestamp(lastServerUpdatedAt),
  }
}
