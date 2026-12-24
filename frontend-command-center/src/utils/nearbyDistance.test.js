import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SAMPLE_DEMO_LOCATION,
  annotateAndSortHospitalsByDistance,
  calculateHaversineKm,
  formatStraightLineDistance,
  hasValidCoordinates,
  isLowAccuracyLocation,
  mapGeolocationError,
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
})
