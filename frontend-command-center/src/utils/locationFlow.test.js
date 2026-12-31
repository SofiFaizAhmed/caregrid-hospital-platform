import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import {
  formatSuggestedCityLabel,
  getCitySuggestionDismissLabel,
  shouldShowLocationBadge,
  suggestCityFromLocation,
} from './citySuggestion.js'
import {
  SAMPLE_DEMO_LOCATIONS_BY_CITY_ID,
  annotateAndSortHospitalsByDistance,
  createInitialLocationState,
  getSampleLocationForCity,
  locationReducer,
  mapGeolocationError,
} from './nearbyDistance.js'

const SIX_CITY_OPTIONS = [
  { cityId: 'bengaluru-ka', name: 'Bengaluru, Karnataka', state: 'Karnataka' },
  {
    cityId: 'chhatrapati-sambhajinagar-mh',
    name: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
    state: 'Maharashtra',
  },
  { cityId: 'jammu-jk', name: 'Jammu, Jammu and Kashmir', state: 'Jammu and Kashmir' },
  { cityId: 'mumbai-mh', name: 'Mumbai, Maharashtra', state: 'Maharashtra' },
  { cityId: 'new-delhi', name: 'New Delhi', state: 'Delhi' },
  { cityId: 'srinagar-jk', name: 'Srinagar, Jammu and Kashmir', state: 'Jammu and Kashmir' },
]

const HOSPITALS_BY_CITY_NAME = {
  'New Delhi': [
    { id: 'hosp-001', name: 'Delhi Central', latitude: 28.613939, longitude: 77.209021 },
  ],
  'Srinagar, Jammu and Kashmir': [
    { id: 'hosp-sgr-001', name: 'Dal Lake Campus', latitude: 34.083656, longitude: 74.797371 },
    { id: 'hosp-sgr-002', name: 'Valley West Campus', latitude: 34.0912, longitude: 74.7721 },
  ],
  'Bengaluru, Karnataka': [
    { id: 'hosp-blr-001', name: 'Cubbon Campus', latitude: 12.9716, longitude: 77.5946 },
    { id: 'hosp-blr-002', name: 'Indiranagar Demo', latitude: 12.9784, longitude: 77.6408 },
  ],
}

/**
 * Mirrors CityHospitalBrowser.jsx's exact single-authoritative-request-ID lifecycle
 * against the real production reducers and helper functions.
 */
function createBrowserLocationHarness({
  initialCity = '',
  savedCity = '',
  route = '/hospitals',
} = {}) {
  let refSeq = 0
  let isMounted = true
  let locationState = createInitialLocationState()
  let selectedCity = initialCity
  let feedStatus = initialCity ? 'live' : 'idle'
  let citySuggestion = null
  let suggestionNotice = ''
  const pendingCallbacks = new Map()
  const user = savedCity ? { username: 'demo_user', savedCity } : null

  function nextLocationRequestId() {
    refSeq += 1
    return refSeq
  }

  function resolveCityId(cityName) {
    const trimmed = String(cityName || '').trim().toLowerCase()
    if (!trimmed) {
      return ''
    }
    const found = SIX_CITY_OPTIONS.find(
      (item) =>
        item.cityId.toLowerCase() === trimmed ||
        item.name.trim().toLowerCase() === trimmed
    )
    return found ? found.cityId : ''
  }

  function dispatch(action) {
    locationState = locationReducer(locationState, action)
    // Invariant: whenever refSeq leads a dispatched action, state.requestSeq matches it.
    if (typeof action.requestId === 'number' && action.type !== 'DEVICE_SUCCESS' && action.type !== 'DEVICE_ERROR') {
      assert.equal(
        locationState.requestSeq,
        refSeq,
        `requestSeq drifted for action ${action.type}: reducer=${locationState.requestSeq} ref=${refSeq}`
      )
    }
  }

  function clickUseMyLocation() {
    const requestId = nextLocationRequestId()
    citySuggestion = null
    suggestionNotice = ''
    dispatch({ type: 'BEGIN_DEVICE', requestId })

    pendingCallbacks.set(requestId, {
      resolve(position) {
        if (!isMounted || requestId !== refSeq) {
          return
        }
        const nextLocation = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyMeters:
            typeof position.coords.accuracy === 'number'
              ? position.coords.accuracy
              : null,
          label: 'Your current location (in-memory only)',
          source: 'device',
        }
        dispatch({ type: 'DEVICE_SUCCESS', requestId, location: nextLocation })

        const match = suggestCityFromLocation({
          location: nextLocation,
          cityOptions: SIX_CITY_OPTIONS,
          currentCityId: resolveCityId(selectedCity),
        })
        if (match.status === 'suggested' && match.city) {
          citySuggestion = { city: match.city, message: match.message }
          suggestionNotice = ''
        } else if (match.status !== 'same_city' && match.message) {
          citySuggestion = null
          suggestionNotice = match.message
        } else {
          citySuggestion = null
          suggestionNotice = ''
        }
      },
      reject(geoError) {
        if (!isMounted || requestId !== refSeq) {
          return
        }
        citySuggestion = null
        suggestionNotice = ''
        dispatch({
          type: 'DEVICE_ERROR',
          requestId,
          errorMessage: mapGeolocationError(geoError),
        })
      },
    })

    return requestId
  }

  function clickSwitch() {
    if (!citySuggestion?.city?.name) {
      return
    }
    const targetName = citySuggestion.city.name
    const requestId = nextLocationRequestId()
    dispatch({ type: 'CANCEL_PENDING', requestId })
    citySuggestion = null
    suggestionNotice = ''
    selectedCity = targetName
    feedStatus = 'live'
  }

  function clickKeepCurrentOrChooseManually() {
    const requestId = nextLocationRequestId()
    dispatch({ type: 'CANCEL_PENDING', requestId })
    citySuggestion = null
    suggestionNotice = ''
  }

  function changeCity(nextCity) {
    const requestId = nextLocationRequestId()
    citySuggestion = null
    suggestionNotice = ''
    if (locationState.userLocation?.source === 'sample') {
      dispatch({ type: 'CLEAR', requestId })
    } else {
      dispatch({ type: 'CANCEL_PENDING', requestId })
    }
    selectedCity = nextCity
    feedStatus = nextCity ? 'live' : 'idle'
  }

  function clickTrySample() {
    const sample = getSampleLocationForCity(selectedCity, SIX_CITY_OPTIONS)
    if (!sample) {
      return
    }
    const requestId = nextLocationRequestId()
    citySuggestion = null
    suggestionNotice = ''
    dispatch({ type: 'SELECT_SAMPLE', location: sample, requestId })
  }

  function clickClearOrCancel() {
    const requestId = nextLocationRequestId()
    citySuggestion = null
    suggestionNotice = ''
    dispatch({ type: 'CLEAR', requestId })
  }

  function authChangeOrLogout() {
    const requestId = nextLocationRequestId()
    citySuggestion = null
    suggestionNotice = ''
    dispatch({ type: 'CLEAR', requestId })
  }

  function unmount() {
    isMounted = false
    refSeq += 1
  }

  function snapshot(searchHospitalsOverride) {
    const hospitals = searchHospitalsOverride ?? (HOSPITALS_BY_CITY_NAME[selectedCity] || [])
    const visibleHospitals = annotateAndSortHospitalsByDistance(
      hospitals,
      locationState.userLocation
    )
    return {
      route,
      refSeq,
      locationState,
      selectedCity,
      savedCity: user?.savedCity ?? '',
      citySuggestion,
      suggestionNotice,
      dismissLabel: getCitySuggestionDismissLabel(selectedCity),
      showLocationBadge: shouldShowLocationBadge({
        userLocation: locationState.userLocation,
        feedStatus,
        visibleHospitalCount: visibleHospitals.length,
      }),
      visibleHospitals,
      pendingCallbacks,
    }
  }

  return {
    clickUseMyLocation,
    clickSwitch,
    clickKeepCurrentOrChooseManually,
    changeCity,
    clickTrySample,
    clickClearOrCancel,
    authChangeOrLogout,
    unmount,
    snapshot,
  }
}

describe('multi-request location UI sequence & sync regression tests', () => {
  it('handles repeated Switch -> success sequences (New Delhi -> Srinagar -> Bengaluru) without getting stuck', () => {
    for (const scenario of [
      { route: '/hospitals', initialCity: 'New Delhi', savedCity: '' },
      { route: '/home', initialCity: 'New Delhi', savedCity: 'New Delhi' },
    ]) {
      const ui = createBrowserLocationHarness(scenario)

      // Request 1: Srinagar fix while viewing New Delhi
      const req1 = ui.clickUseMyLocation()
      assert.equal(ui.snapshot().locationState.isLocating, true)
      ui.snapshot().pendingCallbacks.get(req1).resolve({
        coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 300 },
      })

      let snap = ui.snapshot()
      assert.equal(snap.locationState.isLocating, false)
      assert.equal(snap.citySuggestion?.city.cityId, 'srinagar-jk')
      assert.equal(
        snap.citySuggestion?.message,
        'Your browser location looks closest to Srinagar, Jammu and Kashmir. Switch to this city?'
      )
      assert.equal(snap.dismissLabel, 'Keep Current City')

      // Click Switch -> Srinagar (savedCity stays unchanged)
      ui.clickSwitch()
      snap = ui.snapshot()
      assert.equal(snap.selectedCity, 'Srinagar, Jammu and Kashmir')
      assert.equal(snap.savedCity, scenario.savedCity)
      assert.equal(snap.locationState.requestSeq, snap.refSeq)
      assert.equal(snap.showLocationBadge, true)
      assert.ok(snap.visibleHospitals[0].computedDistanceKm < 1)

      // Request 2 (previously broke!): Bengaluru fix while viewing Srinagar
      const req2 = ui.clickUseMyLocation()
      assert.equal(ui.snapshot().locationState.isLocating, true)
      ui.snapshot().pendingCallbacks.get(req2).resolve({
        coords: { latitude: 12.9716, longitude: 77.5946, accuracy: 400 },
      })

      snap = ui.snapshot()
      assert.equal(snap.locationState.isLocating, false)
      assert.equal(snap.citySuggestion?.city.cityId, 'bengaluru-ka')
      assert.equal(
        snap.citySuggestion?.message,
        'Your browser location looks closest to Bengaluru, Karnataka. Switch to this city?'
      )

      // Click Switch -> Bengaluru; distances must reflect Bengaluru, NOT Srinagar
      ui.clickSwitch()
      snap = ui.snapshot()
      assert.equal(snap.selectedCity, 'Bengaluru, Karnataka')
      assert.equal(snap.savedCity, scenario.savedCity)
      assert.equal(snap.locationState.isLocating, false)
      assert.equal(snap.locationState.requestSeq, snap.refSeq)
      assert.equal(snap.visibleHospitals[0].id, 'hosp-blr-001')
      assert.ok(
        snap.visibleHospitals[0].computedDistanceKm < 1,
        `Expected < 1 km in Bengaluru, got ${snap.visibleHospitals[0].computedDistanceKm}`
      )

      // Request 3: Verify a third sequential request still resolves cleanly
      const req3 = ui.clickUseMyLocation()
      ui.snapshot().pendingCallbacks.get(req3).resolve({
        coords: { latitude: 19.076, longitude: 72.8777, accuracy: 500 },
      })
      snap = ui.snapshot()
      assert.equal(snap.locationState.isLocating, false)
      assert.equal(snap.citySuggestion?.city.cityId, 'mumbai-mh')
      assert.equal(snap.locationState.requestSeq, snap.refSeq)
    }
  })

  it('handles Keep Current City -> timeout (wipes old reading) -> immediate retry -> success', () => {
    const ui = createBrowserLocationHarness({
      initialCity: 'New Delhi',
      savedCity: 'New Delhi',
      route: '/home',
    })

    // Request 1: resolves to Srinagar, user clicks Keep Current City
    const req1 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req1).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 250 },
    })
    assert.equal(ui.snapshot().citySuggestion?.city.cityId, 'srinagar-jk')
    ui.clickKeepCurrentOrChooseManually()

    let snap = ui.snapshot()
    assert.equal(snap.selectedCity, 'New Delhi')
    assert.equal(snap.citySuggestion, null)
    assert.equal(snap.locationState.requestSeq, snap.refSeq)

    // Request 2: times out -> stops loading, shows error, AND clears old Srinagar reading
    const req2 = ui.clickUseMyLocation()
    assert.equal(ui.snapshot().locationState.isLocating, true)
    ui.snapshot().pendingCallbacks.get(req2).reject({ code: 3 })

    snap = ui.snapshot()
    assert.equal(snap.locationState.isLocating, false)
    assert.equal(snap.locationState.userLocation, null)
    assert.match(snap.locationState.locationError, /timed out/i)
    assert.equal(snap.showLocationBadge, false)
    assert.equal(snap.visibleHospitals[0].computedDistanceKm, null)

    // Request 3: immediate retry succeeds and clears the timeout error
    const req3 = ui.clickUseMyLocation()
    assert.equal(ui.snapshot().locationState.locationError, '')
    assert.equal(ui.snapshot().locationState.isLocating, true)
    ui.snapshot().pendingCallbacks.get(req3).resolve({
      coords: { latitude: 28.613939, longitude: 77.209021, accuracy: 200 },
    })

    snap = ui.snapshot()
    assert.equal(snap.locationState.isLocating, false)
    assert.equal(snap.locationState.locationError, '')
    assert.equal(snap.citySuggestion, null)
    assert.equal(snap.showLocationBadge, true)
    assert.ok(snap.visibleHospitals[0].computedDistanceKm < 0.1)
  })

  it('clears prior device readings on permission denial or unavailable error and allows retry', () => {
    const ui = createBrowserLocationHarness({ initialCity: 'Srinagar, Jammu and Kashmir' })

    const req1 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req1).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 300 },
    })
    assert.equal(ui.snapshot().showLocationBadge, true)

    // Denial clears old Srinagar fix
    const req2 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req2).reject({ code: 1 })
    let snap = ui.snapshot()
    assert.equal(snap.locationState.isLocating, false)
    assert.equal(snap.locationState.userLocation, null)
    assert.match(snap.locationState.locationError, /denied/i)
    assert.equal(snap.showLocationBadge, false)

    // Unavailable error also keeps reading cleared
    const req3 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req3).reject({ code: 2 })
    snap = ui.snapshot()
    assert.equal(snap.locationState.isLocating, false)
    assert.equal(snap.locationState.userLocation, null)
    assert.match(snap.locationState.locationError, /could not determine/i)

    // Retry still succeeds
    const req4 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req4).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 300 },
    })
    assert.equal(ui.snapshot().locationState.isLocating, false)
    assert.ok(ui.snapshot().locationState.userLocation)
  })

  it('handles low accuracy, unsupported/distant location, Choose manually, and hides sorting badge with no hospital list', () => {
    // No city selected yet
    const ui = createBrowserLocationHarness({ initialCity: '' })
    const req1 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req1).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 400 },
    })

    let snap = ui.snapshot()
    assert.equal(snap.dismissLabel, 'Choose manually')
    assert.equal(snap.showLocationBadge, false)
    assert.equal(snap.citySuggestion?.city.cityId, 'srinagar-jk')

    // Click Choose manually (stays with no city selected, badge stays hidden)
    ui.clickKeepCurrentOrChooseManually()
    snap = ui.snapshot()
    assert.equal(snap.selectedCity, '')
    assert.equal(snap.citySuggestion, null)
    assert.equal(snap.showLocationBadge, false)

    // Low accuracy (> 25 km)
    const req2 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req2).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 30_000 },
    })
    snap = ui.snapshot()
    assert.equal(snap.citySuggestion, null)
    assert.match(snap.suggestionNotice, /too approximate/i)
    assert.equal(snap.showLocationBadge, false)

    // Unsupported/distant location (London)
    const req3 = ui.clickUseMyLocation()
    ui.snapshot().pendingCallbacks.get(req3).resolve({
      coords: { latitude: 51.5074, longitude: -0.1278, accuracy: 300 },
    })
    snap = ui.snapshot()
    assert.equal(snap.citySuggestion, null)
    assert.match(snap.suggestionNotice, /outside our currently supported cities/i)
    assert.equal(snap.showLocationBadge, false)

    // Even when a city IS selected, 0 visible hospitals hides "Sorted by your device location"
    ui.changeCity('Srinagar, Jammu and Kashmir')
    snap = ui.snapshot([])
    assert.equal(snap.showLocationBadge, false)
    assert.equal(
      shouldShowLocationBadge({
        userLocation: { latitude: 34.08, longitude: 74.79, source: 'device' },
        feedStatus: 'offline',
        visibleHospitalCount: 2,
      }),
      false
    )
    assert.equal(
      shouldShowLocationBadge({
        userLocation: { latitude: 34.08, longitude: 74.79, source: 'device' },
        feedStatus: 'loading',
        visibleHospitalCount: 2,
      }),
      false
    )
  })

  it('ignores late callbacks after cancel, manual city selection, sample override, logout, and unmount', () => {
    const ui = createBrowserLocationHarness({ initialCity: 'New Delhi' })

    // Cancel pending first request
    const req1 = ui.clickUseMyLocation()
    ui.clickClearOrCancel()
    ui.snapshot().pendingCallbacks.get(req1).resolve({
      coords: { latitude: 19.076, longitude: 72.8777, accuracy: 200 },
    })
    assert.equal(ui.snapshot().locationState.userLocation, null)
    assert.equal(ui.snapshot().locationState.isLocating, false)

    // Manual city change cancels pending request
    const req2 = ui.clickUseMyLocation()
    ui.changeCity('Bengaluru, Karnataka')
    ui.snapshot().pendingCallbacks.get(req2).resolve({
      coords: { latitude: 19.076, longitude: 72.8777, accuracy: 200 },
    })
    assert.equal(ui.snapshot().locationState.userLocation, null)
    assert.equal(ui.snapshot().citySuggestion, null)

    // Sample selection overrides pending device request
    const req3 = ui.clickUseMyLocation()
    ui.clickTrySample()
    ui.snapshot().pendingCallbacks.get(req3).reject({ code: 1 })
    assert.deepEqual(
      ui.snapshot().locationState.userLocation,
      SAMPLE_DEMO_LOCATIONS_BY_CITY_ID['bengaluru-ka']
    )
    assert.equal(ui.snapshot().locationState.locationError, '')

    // Logout / auth change invalidates pending request and clears location
    const req4 = ui.clickUseMyLocation()
    ui.authChangeOrLogout()
    ui.snapshot().pendingCallbacks.get(req4).resolve({
      coords: { latitude: 34.0837, longitude: 74.7974, accuracy: 200 },
    })
    assert.equal(ui.snapshot().locationState.userLocation, null)
    assert.equal(ui.snapshot().locationState.isLocating, false)

    // Unmount invalidates late callback
    const req5 = ui.clickUseMyLocation()
    ui.unmount()
    ui.snapshot().pendingCallbacks.get(req5).resolve({
      coords: { latitude: 12.9716, longitude: 77.5946, accuracy: 200 },
    })
    assert.equal(ui.snapshot().locationState.userLocation, null)
  })

  it('formats suggested city names without duplicating the state name', () => {
    assert.equal(
      formatSuggestedCityLabel({ name: 'Srinagar, Jammu and Kashmir', state: 'Jammu and Kashmir' }),
      'Srinagar, Jammu and Kashmir'
    )
    assert.equal(
      formatSuggestedCityLabel({ name: 'New Delhi', state: 'Delhi' }),
      'New Delhi'
    )
    assert.equal(
      formatSuggestedCityLabel({ name: 'Demo City', state: 'Demo State' }),
      'Demo City (Demo State)'
    )
    assert.equal(
      formatSuggestedCityLabel({ name: 'Indira Pradeshpur', state: 'Pradesh' }),
      'Indira Pradeshpur (Pradesh)'
    )
  })

  it('verifies CityHospitalBrowser, and HospitalsPage wire one authoritative request ID and helpers', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const browserSource = fs.readFileSync(
      path.join(here, '../components/CityHospitalBrowser.jsx'),
      'utf8'
    )
    const page = fs.readFileSync(path.join(here, '../pages/HospitalsPage.jsx'), 'utf8')
    // Exactly one increment inside nextLocationRequestId() and one in unmount cleanup
    const increments = browserSource.match(/locationRequestSeqRef\.current\s*\+=\s*1/g) || []
    assert.equal(increments.length, 2)
    assert.equal(browserSource.includes('++locationRequestSeqRef.current'), false)

    // Every non-callback dispatchLocation call passes requestId
    const dispatchCalls = browserSource.match(/dispatchLocation\(\{[\s\S]*?\}\)/g) || []
    assert.ok(dispatchCalls.length >= 9)
    for (const call of dispatchCalls) {
      assert.ok(call.includes('requestId'), `Missing requestId in ${call}`)
    }

    assert.ok(browserSource.includes('getCitySuggestionDismissLabel(selectedCity)'))
    assert.ok(browserSource.includes('shouldShowLocationBadge({'))
    assert.equal(browserSource.includes('localStorage'), false)
    assert.equal(browserSource.includes('sessionStorage'), false)
    assert.ok(page.includes('const showCatalogue = localPractice || hostedPortfolio'))
    assert.ok(page.includes('{showCatalogue ? ('))
    assert.ok(page.includes('<PracticeDirectory'))
    assert.equal(page.includes('hostedHome'), false)
    assert.ok(page.includes('<CityHospitalBrowser'))
    assert.ok(page.includes('initialCity={savedCity}'))
  })
})
