/**
 * Pure focus-restoration helpers for CityHospitalBrowser's location disclosure.
 * Ensures explicit Clear/Cancel restores focus to the returning toggle button
 * (whether expanded or collapsed) while unrelated updates never steal focus.
 */

export function createLocationFocusState() {
  return { pendingFocusRestore: false, preferredTarget: 'toggle' }
}

export function armLocationToggleFocus() {
  return { pendingFocusRestore: true, preferredTarget: 'toggle' }
}

export function armLocationErrorDismissFocus({ locationPanelExpanded = false } = {}) {
  return {
    pendingFocusRestore: true,
    preferredTarget: locationPanelExpanded ? 'retry' : 'toggle',
  }
}

export function disarmLocationToggleFocus(state) {
  if (!state?.pendingFocusRestore) {
    return state || createLocationFocusState()
  }
  return createLocationFocusState()
}

export function consumeLocationToggleFocus({
  state,
  hasForcedLocationOpen,
  targetElement,
  retryElement = null,
} = {}) {
  if (!state?.pendingFocusRestore) {
    return {
      nextState: state || createLocationFocusState(),
      didFocus: false,
    }
  }

  const wantsRetry = state.preferredTarget === 'retry'
  if (!wantsRetry && hasForcedLocationOpen) {
    return {
      nextState: state,
      didFocus: false,
    }
  }

  const candidate = wantsRetry ? retryElement || targetElement : targetElement
  let didFocus = false
  if (candidate && typeof candidate.focus === 'function') {
    candidate.focus({ preventScroll: true })
    didFocus = true
  }

  return {
    nextState: createLocationFocusState(),
    didFocus,
  }
}

export function toggleLocationControls(showLocationControls) {
  return !showLocationControls
}

export function getLocationDisclosureState({
  showLocationControls = false,
  hasForcedLocationOpen = false,
  isLocating = false,
} = {}) {
  if (hasForcedLocationOpen) {
    return {
      mode: 'status',
      label: isLocating ? 'Location request active' : 'Location options active',
      ariaExpanded: true,
    }
  }

  return {
    mode: 'button',
    label: showLocationControls ? 'Hide location options' : 'Location options',
    ariaExpanded: Boolean(showLocationControls),
  }
}
