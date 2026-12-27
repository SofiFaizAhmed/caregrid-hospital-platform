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
