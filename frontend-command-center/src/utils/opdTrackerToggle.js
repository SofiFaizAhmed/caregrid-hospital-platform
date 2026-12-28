export const OPD_TRACKER_HASH = '#opd-tracker-heading'
export const OPD_TRACKER_HEADING_ID = 'opd-tracker-heading'
export const HEADER_TRACK_OPD_BUTTON_ID = 'header-track-opd-btn'

/**
 * Match the static OPD tracker anchor only — tracking codes must never be placed in URLs.
 */
export function isOpdTrackerHash(hash = '') {
  return typeof hash === 'string' && hash.trim().toLowerCase() === OPD_TRACKER_HASH
}

export function shouldPushOpdTrackerHistory(currentHash = '') {
  return !isOpdTrackerHash(currentHash)
}

export function buildOpdTrackerOpenTarget({
  pathname = '/hospitals',
  search = '',
} = {}) {
  return {
    pathname,
    search,
    hash: OPD_TRACKER_HASH,
  }
}

export function buildOpdTrackerCloseTarget({
  pathname = '/hospitals',
  search = '',
} = {}) {
  return {
    pathname,
    search,
    hash: '',
  }
}

/**
 * Restore focus to the header Track OPD button only on a real open -> closed transition
 * when focus was inside the unmounting tracker or dropped to body/null.
 */
export function shouldRestoreTrackerFocus({
  wasOpen = false,
  isOpen = false,
  activeElement = null,
  bodyElement = null,
  focusWasInsideTracker = false,
} = {}) {
  if (!wasOpen || isOpen) {
    return false
  }
  if (focusWasInsideTracker) {
    return true
  }
  return !activeElement || activeElement === bodyElement
}

/**
 * Move keyboard focus to a control and keep it visible in the viewport.
 * Intentionally omits preventScroll so returning from scrolled lists or modals stays obvious.
 */
export function focusControlVisibly(element) {
  if (!element) {
    return false
  }
  let focused = false
  if (typeof element.focus === 'function') {
    element.focus()
    focused = true
  }
  if (typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ block: 'nearest' })
  }
  return focused
}
