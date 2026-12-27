import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import {
  MAX_CITY_ACCURACY_METERS,
  MAX_CITY_MATCH_RADIUS_KM,
  MIN_BOUNDARY_GAP_KM,
  suggestCityFromLocation,
} from './citySuggestion.js'
import {
  SAMPLE_DEMO_LOCATIONS_BY_CITY_ID,
  applyDeviceLocationError,
  applyDeviceLocationSuccess,
  beginDeviceLocationRequest,
  cancelPendingLocationRequest,
  clearUserLocation,
  createInitialLocationState,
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

describe('citySuggestion local in-memory matcher & rules', () => {
  it('matches each of the 6 supported canonical cities reliably and requires confirmation when different', () => {
    for (const option of SIX_CITY_OPTIONS) {
      const sample = SAMPLE_DEMO_LOCATIONS_BY_CITY_ID[option.cityId]
      const suggested = suggestCityFromLocation({
        location: { latitude: sample.latitude, longitude: sample.longitude, accuracyMeters: 1000 },
        cityOptions: SIX_CITY_OPTIONS,
        currentCityId: option.cityId === 'new-delhi' ? 'mumbai-mh' : 'new-delhi',
      })
      assert.equal(suggested.status, 'suggested', option.cityId)
      assert.equal(suggested.city.cityId, option.cityId)
      assert.equal(suggested.city.name, option.name)
      assert.ok(suggested.message.includes(option.name))
      assert.ok(suggested.message.includes(option.state))
      assert.equal(
        suggested.message.includes(`(${option.state})`),
        false,
        `Should not duplicate state label in "${suggested.message}"`
      )

      // When already viewing the matched city, no prompt is shown
      const same = suggestCityFromLocation({
        location: { latitude: sample.latitude, longitude: sample.longitude, accuracyMeters: 500 },
        cityOptions: SIX_CITY_OPTIONS,
        currentCityId: option.cityId,
      })
      assert.equal(same.status, 'same_city')
    }
  })

  it('rejects coarse accuracy (> 25 km), distant/unsupported points (never defaults to Delhi), and border ambiguity', () => {
    const delhi = SAMPLE_DEMO_LOCATIONS_BY_CITY_ID['new-delhi']

    // Coarse accuracy > 25,000 m
    const coarse = suggestCityFromLocation({
      location: {
        latitude: delhi.latitude,
        longitude: delhi.longitude,
        accuracyMeters: MAX_CITY_ACCURACY_METERS + 1,
      },
      cityOptions: SIX_CITY_OPTIONS,
      currentCityId: 'mumbai-mh',
    })
    assert.equal(coarse.status, 'low_accuracy')
    assert.equal(coarse.city, null)

    // Unsupported / distant location (e.g., Aurangabad, Bihar — never falls back to New Delhi)
    const aurangabadBihar = suggestCityFromLocation({
      location: { latitude: 24.7521, longitude: 84.3742, accuracyMeters: 500 },
      cityOptions: SIX_CITY_OPTIONS,
      currentCityId: '',
    })
    assert.equal(aurangabadBihar.status, 'unsupported')
    assert.equal(aurangabadBihar.city, null)
    assert.ok(MAX_CITY_MATCH_RADIUS_KM === 60)

    // Very distant coordinates (e.g., London)
    const distant = suggestCityFromLocation({
      location: { latitude: 51.5074, longitude: -0.1278, accuracyMeters: 500 },
      cityOptions: SIX_CITY_OPTIONS,
      currentCityId: '',
    })
    assert.equal(distant.status, 'unsupported')
    assert.equal(distant.city, null)

    // Boundary uncertainty: midpoint between Srinagar (34.0837, 74.7974) and Jammu (32.7266, 74.8570)
    // Distance to each is ~75 km — even if forced inside radius with a custom pair, gap < max(15, 2 * accuracyKm)
    const tightPair = [
      { cityId: 'srinagar-jk', name: 'Srinagar, Jammu and Kashmir', state: 'Jammu and Kashmir' },
      { cityId: 'jammu-jk', name: 'Jammu, Jammu and Kashmir', state: 'Jammu and Kashmir' },
    ]
    const sgr = SAMPLE_DEMO_LOCATIONS_BY_CITY_ID['srinagar-jk']
    // Close to Srinagar (~5 km) but accuracy 15 km -> required gap = 30 km (safe here)
    // Near midpoint of Mumbai & CSN with two options within 60 km: test exact boundary rule directly
    assert.equal(MIN_BOUNDARY_GAP_KM, 15)
    const boundary = suggestCityFromLocation({
      location: { latitude: sgr.latitude, longitude: sgr.longitude, accuracyMeters: 20_000 },
      cityOptions: tightPair,
      currentCityId: '',
    })
    assert.equal(boundary.status, 'suggested')

    // Exact ambiguous boundary check: two cities ~105 km apart? Use CSN (19.8762, 75.3433) and midpoint?
    // Even better: verify the gap rule with a point ~75 km from each? Use accuracy=20km against
    // Mumbai & CSN with a closer pair check: Srinagar/Jammu midpoint is ~75 km (>60 km -> unsupported).
    const sgrJmuMidpoint = suggestCityFromLocation({
      location: {
        latitude: (34.0837 + 32.7266) / 2,
        longitude: (74.7974 + 74.857) / 2,
        accuracyMeters: 1000,
      },
      cityOptions: tightPair,
      currentCityId: '',
    })
    assert.equal(sgrJmuMidpoint.status, 'unsupported')
    assert.equal(sgrJmuMidpoint.city, null)

    // Direct boundary-gap check (2 synthetic cities ~20 km apart, midpoint gap = ~0 km < 15 km)
    const ambigBoundary = suggestCityFromLocation({
      location: { latitude: 19.09, longitude: 72.88, accuracyMeters: 1000 },
      cityOptions: [
        { cityId: 'city-a', name: 'Demo A', state: 'State A' },
        { cityId: 'city-b', name: 'Demo B', state: 'State B' },
      ],
      anchorsByCityId: {
        'city-a': { latitude: 19.0, longitude: 72.88 },
        'city-b': { latitude: 19.18, longitude: 72.88 },
      },
      currentCityId: '',
    })
    assert.equal(ambigBoundary.status, 'ambiguous')
    assert.equal(ambigBoundary.city, null)

    // Invalid coordinates
    const invalid = suggestCityFromLocation({
      location: { latitude: NaN, longitude: 77.2, accuracyMeters: 100 },
      cityOptions: SIX_CITY_OPTIONS,
      currentCityId: '',
    })
    assert.equal(invalid.status, 'invalid')
    assert.equal(invalid.city, null)
  })

  it('ignores late geolocation callbacks after manual city switch, cancel, clear, or auth reset', () => {
    const req1 = beginDeviceLocationRequest(createInitialLocationState())
    const req1Id = req1.requestSeq

    // Manual city switch / cancel invalidates pending callback
    const cancelled = cancelPendingLocationRequest(req1)
    assert.equal(cancelled.isLocating, false)
    const afterLate = applyDeviceLocationSuccess(cancelled, {
      requestId: req1Id,
      location: { latitude: 19.076, longitude: 72.8777, accuracyMeters: 200, source: 'device' },
    })
    assert.equal(afterLate.userLocation, null)

    // Clear / logout reset invalidates pending error callback
    const cleared = clearUserLocation(req1)
    const afterLateErr = applyDeviceLocationError(cleared, {
      requestId: req1Id,
      errorMessage: 'Location permission was denied.',
    })
    assert.equal(afterLateErr.locationError, '')
  })

  it('keeps the full mobile sample location badge label wrapped without overflow clipping', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const browserSource = fs.readFileSync(
      path.join(here, '../components/CityHospitalBrowser.jsx'),
      'utf8'
    )
    assert.ok(
      browserSource.includes('text-wrap text-break mw-100 lh-sm'),
      'Expected mobile badge wrap classes on userLocation.label badge'
    )
    assert.ok(
      browserSource.includes("userLocation.label || 'Sample Demo Location'"),
      'Expected full readable userLocation.label preserved in badge'
    )
    assert.equal(
      browserSource.includes('overflow-x-hidden'),
      false,
      'Must not mask mobile layout issues with overflow-x-hidden'
    )
  })
})
