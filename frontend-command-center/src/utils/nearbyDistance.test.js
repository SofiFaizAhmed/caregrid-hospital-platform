import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SAMPLE_DEMO_LOCATION,
  annotateAndSortHospitalsByDistance,
  applyDeviceLocationError,
  applyDeviceLocationSuccess,
  beginDeviceLocationRequest,
  calculateHaversineKm,
  cancelPendingLocationRequest,
  clearUserLocation,
  createInitialLocationState,
  formatStraightLineDistance,
  getSampleLocationForCity,
  hasValidCoordinates,
  isLowAccuracyLocation,
  locationReducer,
  mapGeolocationError,
  selectSampleDemoLocation,
} from './nearbyDistance.js'

describe('nearbyDistance pure helpers', () => {
  it('validates coordinate pairs strictly', () => {
    assert.equal(hasValidCoordinates(28.6139, 77.209), true)
    assert.equal(hasValidCoordinates(0, 0), true)
    assert.equal(hasValidCoordinates(-90, 180), true)
    assert.equal(hasValidCoordinates(90, -180), true)

    for (const [lat, lon] of [
      [null, 77.2],
      [28.6, null],
      [undefined, 77.2],
      [NaN, 77.2],
      [28.6, Infinity],
      ['28.6', 77.2],
      [28.6, '77.2'],
      [true, 77.2],
      [95, 77.2],
      [28.6, -181],
    ]) {
      assert.equal(
        hasValidCoordinates(lat, lon),
        false,
        `Expected invalid for (${String(lat)}, ${String(lon)})`
      )
    }
  })

  it('computes Haversine straight-line distance accurately and returns null on invalid input', () => {
    const pointA = { latitude: 28.6139, longitude: 77.209 }
    const pointB = { latitude: 28.7041, longitude: 77.1025 }

    assert.equal(calculateHaversineKm(pointA, pointA), 0)

    const km = calculateHaversineKm(pointA, pointB)
    assert.equal(typeof km, 'number')
    assert.ok(km > 13 && km < 16, `Expected ~14.4 km, got ${km}`)

    assert.equal(calculateHaversineKm(null, pointB), null)
    assert.equal(calculateHaversineKm(pointA, { latitude: 28.6, longitude: null }), null)

    assert.equal(formatStraightLineDistance(0.04), '< 0.1 km away (approx. straight-line)')
    assert.equal(formatStraightLineDistance(3.46), '~3.5 km away (approx. straight-line)')
    assert.equal(formatStraightLineDistance(null), 'Distance unavailable')
  })

  it('sorts strictly from latitude/longitude ignoring contradictory distanceKm and puts missing coords last', () => {
    const hospitals = [
      {
        id: 'missing',
        name: 'No Coords Clinic',
        distanceKm: 0.1, // intentionally misleadingly small
        latitude: null,
        longitude: null,
      },
      {
        id: 'far',
        name: 'Far Hospital',
        distanceKm: 0.5, // intentionally contradicts real coordinates
        latitude: 28.7041,
        longitude: 77.1025,
      },
      {
        id: 'near',
        name: 'Near Hospital',
        distanceKm: 99.9, // intentionally contradicts real coordinates
        latitude: 28.614,
        longitude: 77.21,
      },
      {
        id: 'half',
        name: 'Half Coords Clinic',
        distanceKm: 1.0,
        latitude: 28.614,
        longitude: null,
      },
    ]

    // When userLocation is null, original order is preserved with computedDistanceKm: null
    const unsorted = annotateAndSortHospitalsByDistance(hospitals, null)
    assert.deepEqual(
      unsorted.map((h) => h.id),
      ['missing', 'far', 'near', 'half']
    )
    assert.ok(unsorted.every((h) => h.computedDistanceKm === null))

    // When userLocation is active, near -> far -> missing/half (alphabetical tie-break)
    const sorted = annotateAndSortHospitalsByDistance(hospitals, SAMPLE_DEMO_LOCATION)
    assert.deepEqual(
      sorted.map((h) => h.id),
      ['near', 'far', 'half', 'missing']
    )
    assert.ok(sorted[0].computedDistanceKm < sorted[1].computedDistanceKm)
    assert.equal(sorted[2].computedDistanceKm, null)
    assert.equal(sorted[3].computedDistanceKm, null)
  })

  it('maps geolocation errors clearly and flags low-accuracy locations > 5000m', () => {
    assert.match(mapGeolocationError({ code: 1 }), /denied/i)
    assert.match(mapGeolocationError({ code: 1 }), /manual city selection/i)
    assert.match(mapGeolocationError({ code: 2 }), /could not determine/i)
    assert.match(mapGeolocationError({ code: 3 }), /timed out/i)
    assert.match(mapGeolocationError(null), /unavailable/i)

    assert.equal(isLowAccuracyLocation(5000), false)
    assert.equal(isLowAccuracyLocation(5001), true)
    assert.equal(isLowAccuracyLocation(12000), true)
    assert.equal(isLowAccuracyLocation(null), false)
    assert.equal(isLowAccuracyLocation(NaN), false)
  })

  it('clears previous device userLocation on matching DEVICE_ERROR while ignoring stale errors', () => {
    const req1 = beginDeviceLocationRequest(createInitialLocationState(), 1)
    const srinagarLoc = {
      latitude: 34.0837,
      longitude: 74.7974,
      accuracyMeters: 500,
      label: 'Your current location (in-memory only)',
      source: 'device',
    }
    const withSrinagar = applyDeviceLocationSuccess(req1, {
      requestId: 1,
      location: srinagarLoc,
    })
    assert.deepEqual(withSrinagar.userLocation, srinagarLoc)

    // Matching failure on retry must wipe the older Srinagar reading
    const req2 = beginDeviceLocationRequest(withSrinagar, 2)
    const afterTimeout = applyDeviceLocationError(req2, {
      requestId: 2,
      errorMessage: 'Location request timed out.',
    })
    assert.equal(afterTimeout.userLocation, null)
    assert.equal(afterTimeout.isLocating, false)
    assert.equal(afterTimeout.locationError, 'Location request timed out.')

    // Stale error from an earlier request must NOT wipe a newer accepted fix
    const req3 = beginDeviceLocationRequest(afterTimeout, 3)
    const bengaluruLoc = {
      latitude: 12.9716,
      longitude: 77.5946,
      accuracyMeters: 500,
      label: 'Your current location (in-memory only)',
      source: 'device',
    }
    const withBengaluru = applyDeviceLocationSuccess(req3, {
      requestId: 3,
      location: bengaluruLoc,
    })
    const afterStaleErr = applyDeviceLocationError(withBengaluru, {
      requestId: 2,
      errorMessage: 'Late permission denied.',
    })
    assert.deepEqual(afterStaleErr.userLocation, bengaluruLoc)
    assert.equal(afterStaleErr.locationError, '')
  })

  it('ignores delayed device location success after Clear Location', () => {
    const s0 = createInitialLocationState()
    const s1 = beginDeviceLocationRequest(s0)
    const req1Id = s1.requestSeq
    const afterClear = clearUserLocation(s1)
    assert.equal(afterClear.userLocation, null)
    assert.equal(afterClear.isLocating, false)
    assert.equal(afterClear.locationError, '')

    const afterLateSuccess = applyDeviceLocationSuccess(afterClear, {
      requestId: req1Id,
      location: { latitude: 28.61, longitude: 77.21, source: 'device' },
    })
    assert.equal(afterLateSuccess.userLocation, null)
    assert.equal(afterLateSuccess.isLocating, false)
    assert.equal(afterLateSuccess.requestSeq, afterClear.requestSeq)
  })

  it('ignores delayed device location error after Clear Location', () => {
    const s1 = beginDeviceLocationRequest(createInitialLocationState())
    const req1Id = s1.requestSeq
    const afterClear = clearUserLocation(s1)

    const afterLateError = applyDeviceLocationError(afterClear, {
      requestId: req1Id,
      errorMessage: 'Location permission was denied.',
    })
    assert.equal(afterLateError.locationError, '')
    assert.equal(afterLateError.isLocating, false)
  })

  it('ignores delayed device location success after Try Sample Location', () => {
    const s1 = beginDeviceLocationRequest(createInitialLocationState())
    const req1Id = s1.requestSeq
    const afterSample = selectSampleDemoLocation(s1)
    assert.equal(afterSample.userLocation, SAMPLE_DEMO_LOCATION)

    const afterLateSuccess = applyDeviceLocationSuccess(afterSample, {
      requestId: req1Id,
      location: { latitude: 19.076, longitude: 72.8777, source: 'device' },
    })
    assert.equal(afterLateSuccess.userLocation, SAMPLE_DEMO_LOCATION)
    assert.equal(afterLateSuccess.isLocating, false)
  })

  it('ignores Request 1 when overlapping Request 2 supersedes it', () => {
    const s1 = beginDeviceLocationRequest(createInitialLocationState())
    const req1Id = s1.requestSeq
    const s2 = beginDeviceLocationRequest(s1)
    const req2Id = s2.requestSeq
    assert.notEqual(req1Id, req2Id)

    const loc2 = { latitude: 18.5204, longitude: 73.8567, source: 'device' }
    const loc1 = { latitude: 28.7041, longitude: 77.1025, source: 'device' }

    const afterReq2 = applyDeviceLocationSuccess(s2, {
      requestId: req2Id,
      location: loc2,
    })
    assert.deepEqual(afterReq2.userLocation, loc2)

    const afterLateReq1 = applyDeviceLocationSuccess(afterReq2, {
      requestId: req1Id,
      location: loc1,
    })
    assert.deepEqual(afterLateReq1.userLocation, loc2)
    assert.equal(afterLateReq1.isLocating, false)
  })

  it('cancels a first pending geolocation request while userLocation is still null', () => {
    const s0 = createInitialLocationState()
    const pending = beginDeviceLocationRequest(s0)
    assert.equal(pending.userLocation, null)
    assert.equal(pending.isLocating, true)

    const cancelled = clearUserLocation(pending)
    assert.equal(cancelled.userLocation, null)
    assert.equal(cancelled.isLocating, false)
    assert.equal(cancelled.locationError, '')
    assert.ok(cancelled.requestSeq > pending.requestSeq)

    const lateSuccess = applyDeviceLocationSuccess(cancelled, {
      requestId: pending.requestSeq,
      location: { latitude: 28.61, longitude: 77.21, source: 'device' },
    })
    assert.equal(lateSuccess.userLocation, null)
    assert.equal(lateSuccess.isLocating, false)

    const lateError = applyDeviceLocationError(cancelled, {
      requestId: pending.requestSeq,
      errorMessage: 'Location request timed out.',
    })
    assert.equal(lateError.locationError, '')
    assert.equal(lateError.isLocating, false)
  })

  it('invalidates a pending geolocation request when selectedCity changes', () => {
    const pending = beginDeviceLocationRequest(createInitialLocationState())
    const afterCitySwitch = locationReducer(pending, { type: 'CANCEL_PENDING' })
    assert.equal(afterCitySwitch.isLocating, false)
    assert.equal(afterCitySwitch.locationError, '')
    assert.equal(afterCitySwitch.userLocation, null)
    assert.ok(afterCitySwitch.requestSeq > pending.requestSeq)

    const lateSuccess = applyDeviceLocationSuccess(afterCitySwitch, {
      requestId: pending.requestSeq,
      location: { latitude: 28.61, longitude: 77.21, source: 'device' },
    })
    assert.equal(lateSuccess.userLocation, null)

    const lateError = applyDeviceLocationError(afterCitySwitch, {
      requestId: pending.requestSeq,
      errorMessage: 'Permission denied',
    })
    assert.equal(lateError.locationError, '')

    // Direct helper preserves an already-confirmed location while cancelling pending request
    const withExisting = { ...pending, userLocation: SAMPLE_DEMO_LOCATION }
    const switchedWithExisting = cancelPendingLocationRequest(withExisting)
    assert.equal(switchedWithExisting.isLocating, false)
    assert.equal(switchedWithExisting.userLocation, SAMPLE_DEMO_LOCATION)
  })

  it('keeps sample location active when selected during a pending GPS request', () => {
    const pending = beginDeviceLocationRequest(createInitialLocationState())
    const afterSample = selectSampleDemoLocation(pending)
    assert.equal(afterSample.userLocation, SAMPLE_DEMO_LOCATION)
    assert.equal(afterSample.isLocating, false)
    assert.equal(afterSample.locationError, '')

    const lateSuccess = applyDeviceLocationSuccess(afterSample, {
      requestId: pending.requestSeq,
      location: { latitude: 19.076, longitude: 72.8777, source: 'device' },
    })
    assert.equal(lateSuccess.userLocation, SAMPLE_DEMO_LOCATION)

    const lateError = applyDeviceLocationError(afterSample, {
      requestId: pending.requestSeq,
      errorMessage: 'Timeout',
    })
    assert.equal(lateError.locationError, '')
  })

  it('returns city-specific sample locations keyed by canonical cityId for all 6 cities and null for unsupported', () => {
    const cityOptions = [
      { cityId: 'new-delhi', name: 'New Delhi', state: 'Delhi' },
      {
        cityId: 'chhatrapati-sambhajinagar-mh',
        name: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
        state: 'Maharashtra',
      },
      { cityId: 'srinagar-jk', name: 'Srinagar, Jammu and Kashmir', state: 'Jammu and Kashmir' },
      { cityId: 'jammu-jk', name: 'Jammu, Jammu and Kashmir', state: 'Jammu and Kashmir' },
      { cityId: 'mumbai-mh', name: 'Mumbai, Maharashtra', state: 'Maharashtra' },
      { cityId: 'bengaluru-ka', name: 'Bengaluru, Karnataka', state: 'Karnataka' },
    ]

    for (const opt of cityOptions) {
      const byId = getSampleLocationForCity(opt.cityId, cityOptions)
      const byName = getSampleLocationForCity(opt.name, cityOptions)
      assert.ok(byId, `Expected sample for ${opt.cityId}`)
      assert.deepEqual(byId, byName)
      assert.equal(byId.cityId, opt.cityId)
      assert.equal(byId.source, 'sample')
    }

    const mhByName = getSampleLocationForCity(
      'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      cityOptions
    )
    const mhDist = calculateHaversineKm(mhByName, {
      latitude: 19.876165,
      longitude: 75.343314,
    })
    assert.ok(mhDist < 5, `Expected MH sample < 5 km, got ${mhDist}`)

    // Unsupported / ambiguous cities return null (never fall back to Delhi)
    assert.equal(getSampleLocationForCity('aurangabad-br', cityOptions), null)
    assert.equal(getSampleLocationForCity('Aurangabad, Bihar', cityOptions), null)
    assert.equal(getSampleLocationForCity('Aurangabad', cityOptions), null)
    assert.equal(getSampleLocationForCity('Pune', cityOptions), null)
    assert.equal(getSampleLocationForCity('', cityOptions), null)
    assert.equal(getSampleLocationForCity(null, cityOptions), null)

    // selectSampleDemoLocation with explicit null leaves location cleared (never substitutes Delhi)
    const s = locationReducer(createInitialLocationState(), {
      type: 'SELECT_SAMPLE',
      location: mhByName,
    })
    assert.deepEqual(s.userLocation, mhByName)
    const sNull = locationReducer(s, {
      type: 'SELECT_SAMPLE',
      location: null,
    })
    assert.equal(sNull.userLocation, null)
  })
})
