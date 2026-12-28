import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  armLocationErrorDismissFocus,
  armLocationToggleFocus,
  consumeLocationToggleFocus,
  createLocationFocusState,
  disarmLocationToggleFocus,
  getLocationDisclosureState,
  toggleLocationControls,
} from './locationFocus.js'
import {
  createInitialLocationState,
  locationReducer,
  mapGeolocationError,
} from './nearbyDistance.js'

function createMockFocusableButton() {
  const calls = []
  return {
    calls,
    focus(options) {
      calls.push({ type: 'focus', options })
    },
  }
}

describe('locationFocus behavioral restoration', () => {
  it('restores focus to Hide location options when manually expanded, then preserves focus across Enter collapse and re-open', () => {
    let showLocationControls = false
    let focusState = createLocationFocusState()
    let activeElement = null

    // User manually opens Location options
    showLocationControls = toggleLocationControls(showLocationControls)
    assert.equal(showLocationControls, true)
    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: false,
      }),
      { mode: 'button', label: 'Hide location options', ariaExpanded: true }
    )

    // User activates Try Sample Location -> active status pill replaces button
    focusState = disarmLocationToggleFocus(focusState)
    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: true,
        isLocating: false,
      }),
      { mode: 'status', label: 'Location options active', ariaExpanded: true }
    )

    // User tabs to Clear Location and presses Enter (unconditionally arms focus restore)
    focusState = armLocationToggleFocus()
    assert.equal(focusState.pendingFocusRestore, true)

    // Button returns while manually expanded -> effect focuses Hide location options and disarms
    const returningBtn = createMockFocusableButton()
    const origFocus = returningBtn.focus.bind(returningBtn)
    returningBtn.focus = (opts) => {
      origFocus(opts)
      activeElement = returningBtn
    }

    const disclosureAfterClear = getLocationDisclosureState({
      showLocationControls,
      hasForcedLocationOpen: false,
    })
    assert.deepEqual(disclosureAfterClear, {
      mode: 'button',
      label: 'Hide location options',
      ariaExpanded: true,
    })

    const consumed = consumeLocationToggleFocus({
      state: focusState,
      hasForcedLocationOpen: false,
      targetElement: returningBtn,
    })
    focusState = consumed.nextState
    assert.equal(consumed.didFocus, true)
    assert.equal(activeElement, returningBtn)
    assert.equal(returningBtn.calls.length, 1)
    assert.deepEqual(returningBtn.calls[0].options, { preventScroll: true })
    assert.equal(focusState.pendingFocusRestore, false)

    // User presses Enter -> collapses to Location options (same mounted button keeps focus)
    showLocationControls = toggleLocationControls(showLocationControls)
    assert.equal(showLocationControls, false)
    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: false,
      }),
      { mode: 'button', label: 'Location options', ariaExpanded: false }
    )
    assert.equal(activeElement, returningBtn)

    // User presses Enter again -> re-opens to Hide location options
    showLocationControls = toggleLocationControls(showLocationControls)
    assert.equal(showLocationControls, true)
    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: false,
      }),
      { mode: 'button', label: 'Hide location options', ariaExpanded: true }
    )
    assert.equal(activeElement, returningBtn)
  })

  it('restores focus to Location options after cancelling a pending Use My Location request', () => {
    const showLocationControls = false
    let focusState = disarmLocationToggleFocus(createLocationFocusState())

    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: true,
        isLocating: true,
      }),
      { mode: 'status', label: 'Location request active', ariaExpanded: true }
    )

    // Cancel Location arms focus restoration
    focusState = armLocationToggleFocus()

    // While still forced open, does NOT prematurely focus or disarm
    const prematureBtn = createMockFocusableButton()
    const whileForced = consumeLocationToggleFocus({
      state: focusState,
      hasForcedLocationOpen: true,
      targetElement: prematureBtn,
    })
    assert.equal(whileForced.didFocus, false)
    assert.equal(prematureBtn.calls.length, 0)
    assert.equal(whileForced.nextState.pendingFocusRestore, true)

    // Once cancelled (hasForcedLocationOpen -> false), restores focus to Location options and disarms
    const returningBtn = createMockFocusableButton()
    assert.deepEqual(
      getLocationDisclosureState({
        showLocationControls,
        hasForcedLocationOpen: false,
      }),
      { mode: 'button', label: 'Location options', ariaExpanded: false }
    )
    const afterCancel = consumeLocationToggleFocus({
      state: whileForced.nextState,
      hasForcedLocationOpen: false,
      targetElement: returningBtn,
    })
    assert.equal(afterCancel.didFocus, true)
    assert.equal(returningBtn.calls.length, 1)
    assert.equal(afterCancel.nextState.pendingFocusRestore, false)
  })

  it('never steals focus on background refreshes, city changes, auth changes, or unmount', () => {
    const btn = createMockFocusableButton()

    // Background refresh with disarmed state never calls focus()
    const refreshResult = consumeLocationToggleFocus({
      state: createLocationFocusState(),
      hasForcedLocationOpen: false,
      targetElement: btn,
    })
    assert.equal(refreshResult.didFocus, false)
    assert.equal(btn.calls.length, 0)

    // Pending restore disarmed by city change / auth change / unmount never fires later
    for (const transition of ['city_change', 'auth_change', 'unmount']) {
      let state = armLocationToggleFocus()
      assert.equal(state.pendingFocusRestore, true, transition)
      state = disarmLocationToggleFocus(state)
      const afterTransition = consumeLocationToggleFocus({
        state,
        hasForcedLocationOpen: false,
        targetElement: btn,
      })
      assert.equal(afterTransition.didFocus, false, transition)
      assert.equal(afterTransition.nextState.pendingFocusRestore, false, transition)
    }
    assert.equal(btn.calls.length, 0)

    // Missing DOM ref still disarms cleanly so a later render cannot steal focus
    const missingRef = consumeLocationToggleFocus({
      state: armLocationToggleFocus(),
      hasForcedLocationOpen: false,
      targetElement: null,
    })
    assert.equal(missingRef.didFocus, false)
    assert.equal(missingRef.nextState.pendingFocusRestore, false)
  })

  it('handles mocked geolocation errors without trapping behind an active pill and restores focus on Dismiss', () => {
    // 1. Mocked permission denied while disclosure is collapsed
    let locState = createInitialLocationState()
    locState = locationReducer(locState, { type: 'BEGIN_DEVICE', requestId: 1 })
    locState = locationReducer(locState, {
      type: 'DEVICE_ERROR',
      requestId: 1,
      errorMessage: mapGeolocationError({ code: 1 }),
    })
    assert.match(locState.locationError, /permission was denied/i)
    assert.equal(locState.userLocation, null)
    assert.equal(locState.isLocating, false)

    // hasForcedLocationOpen stays false for locationError so user gets a real toggle button
    const collapsedDisclosure = getLocationDisclosureState({
      showLocationControls: false,
      hasForcedLocationOpen: false,
      isLocating: false,
    })
    assert.deepEqual(collapsedDisclosure, {
      mode: 'button',
      label: 'Location options',
      ariaExpanded: false,
    })

    // Before clicking Dismiss, error alone does not steal focus from wherever the user tabbed
    const toggleBtn = createMockFocusableButton()
    const retryBtn = createMockFocusableButton()
    const unfocused = consumeLocationToggleFocus({
      state: createLocationFocusState(),
      hasForcedLocationOpen: false,
      targetElement: toggleBtn,
      retryElement: retryBtn,
    })
    assert.equal(unfocused.didFocus, false)
    assert.equal(toggleBtn.calls.length, 0)
    assert.equal(retryBtn.calls.length, 0)

    // Clicking Dismiss while collapsed clears error and restores focus to Location options
    const dismissCollapsed = armLocationErrorDismissFocus({
      locationPanelExpanded: false,
    })
    locState = locationReducer(locState, { type: 'CLEAR', requestId: 2 })
    assert.equal(locState.locationError, '')
    const afterCollapsedDismiss = consumeLocationToggleFocus({
      state: dismissCollapsed,
      hasForcedLocationOpen: false,
      targetElement: toggleBtn,
      retryElement: retryBtn,
    })
    assert.equal(afterCollapsedDismiss.didFocus, true)
    assert.equal(toggleBtn.calls.length, 1)
    assert.equal(retryBtn.calls.length, 0)
    assert.equal(afterCollapsedDismiss.nextState.pendingFocusRestore, false)

    // 2. Clicking Dismiss while expanded restores focus to Use My Location retry button
    const dismissExpanded = armLocationErrorDismissFocus({
      locationPanelExpanded: true,
    })
    const afterExpandedDismiss = consumeLocationToggleFocus({
      state: dismissExpanded,
      hasForcedLocationOpen: false,
      targetElement: toggleBtn,
      retryElement: retryBtn,
    })
    assert.equal(afterExpandedDismiss.didFocus, true)
    assert.equal(retryBtn.calls.length, 1)
    assert.equal(toggleBtn.calls.length, 1)
    assert.equal(afterExpandedDismiss.nextState.pendingFocusRestore, false)

    // Falls back to toggle button if retry button ref is unavailable
    const fallback = consumeLocationToggleFocus({
      state: armLocationErrorDismissFocus({ locationPanelExpanded: true }),
      hasForcedLocationOpen: false,
      targetElement: toggleBtn,
      retryElement: null,
    })
    assert.equal(fallback.didFocus, true)
    assert.equal(toggleBtn.calls.length, 2)
  })
})
