export const DEFAULT_IDLE_TIMEOUT_MS = 300_000
export const DEFAULT_IDLE_WARNING_MS = 60_000

function parsePositiveMs(raw, fallback) {
  if (raw === '' || raw === null || raw === undefined) {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    return fallback
  }
  return Math.floor(value)
}

/**
 * Parse configurable idle lock durations safely from env values.
 * Ensures warningMs is always strictly less than timeoutMs.
 */
export function parseIdleConfig({ timeoutMs, warningMs } = {}) {
  const resolvedTimeout = parsePositiveMs(timeoutMs, DEFAULT_IDLE_TIMEOUT_MS)
  const rawWarning = parsePositiveMs(warningMs, DEFAULT_IDLE_WARNING_MS)
  const resolvedWarning =
    rawWarning < resolvedTimeout
      ? rawWarning
      : Math.min(DEFAULT_IDLE_WARNING_MS, Math.floor(resolvedTimeout / 2))

  return {
    timeoutMs: resolvedTimeout,
    warningMs: resolvedWarning,
  }
}

/**
 * Compute lock/warning status strictly from wall-clock elapsed time so
 * sleeping tabs or laptops lock immediately upon wake/focus.
 */
export function computeIdleState({
  nowMs,
  lastActivityAt,
  timeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  warningMs = DEFAULT_IDLE_WARNING_MS,
}) {
  const elapsedMs = Math.max(0, nowMs - lastActivityAt)
  const remainingMs = Math.max(0, timeoutMs - elapsedMs)
  const isLocked = elapsedMs >= timeoutMs
  const isWarning = !isLocked && remainingMs <= warningMs

  return {
    isLocked,
    isWarning,
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
  }
}
