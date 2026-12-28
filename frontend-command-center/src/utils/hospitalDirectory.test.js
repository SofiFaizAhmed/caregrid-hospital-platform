import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  directory,
  directoryCity,
  findHospitals,
  getBackendCityName,
  resolveCanonicalCityId,
} from './hospitalDirectory.js'

test('each of the six cities has a government source, canonical cityId, and unique name/locality pairs only', () => {
  assert.equal(directory.length, 6)
  assert.equal(new Set(directory.map((g) => g.cityId)).size, 6)
  assert.equal(directory.flatMap((group) => group.hospitals).length, 40)
  for (const { cityId, backendName, source, hospitals } of directory) {
    assert.ok(cityId && backendName)
    const url = new URL(source)
    assert.equal(url.protocol, 'https:')
    assert.match(url.hostname, /\.(gov|nic)\.in$/)
    assert.equal(new Set(hospitals.map(([name]) => name)).size, hospitals.length)
    for (const entry of hospitals) {
      assert.equal(entry.length, 2)
      assert.ok(entry.every((text) => typeof text === 'string' && text.trim()))
    }
  }
})

test('city selection keeps ambiguous or unsupported places open for a choice', () => {
  assert.equal(
    directoryCity('Aurangabad, Maharashtra'),
    'Chhatrapati Sambhajinagar (Aurangabad)'
  )
  assert.equal(
    directoryCity('Chhatrapati Sambhajinagar (Aurangabad), Maharashtra'),
    'Chhatrapati Sambhajinagar (Aurangabad)'
  )
  assert.equal(
    directoryCity('chhatrapati-sambhajinagar-mh'),
    'Chhatrapati Sambhajinagar (Aurangabad)'
  )
  assert.equal(directoryCity('Aurangabad'), '')
  assert.equal(directoryCity('Aurangabad, Bihar'), '')
  assert.equal(directoryCity('aurangabad-br'), '')
  assert.equal(directoryCity('Bangalore'), 'Bengaluru')
  assert.equal(directoryCity('bengaluru-ka'), 'Bengaluru')
  assert.equal(directoryCity('Unknown'), '')
  assert.equal(directoryCity(''), '')
})

test('Chhatrapati Sambhajinagar resolves all 8 directory hospitals across backend name, cityId, and state aliases', () => {
  for (const input of [
    'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
    'Chhatrapati Sambhajinagar (Aurangabad)',
    'chhatrapati-sambhajinagar-mh',
    'Aurangabad, Maharashtra',
    'Aurangabad (MH)',
  ]) {
    const groups = findHospitals(input, '')
    assert.equal(groups.length, 1, input)
    assert.equal(groups[0].cityId, 'chhatrapati-sambhajinagar-mh', input)
    assert.equal(groups[0].hospitals.length, 8, input)
    assert.equal(resolveCanonicalCityId(input), 'chhatrapati-sambhajinagar-mh', input)
    assert.equal(
      getBackendCityName(input),
      'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      input
    )
  }
})

test('Aurangabad, Bihar and unqualified Aurangabad never silently match Maharashtra', () => {
  for (const input of ['Aurangabad, Bihar', 'aurangabad-br', 'Aurangabad', '  aurangabad  ']) {
    assert.deepEqual(findHospitals(input, ''), [], input)
    assert.equal(resolveCanonicalCityId(input), '', input)
    assert.equal(directoryCity(input), '', input)
  }
  assert.equal(getBackendCityName('Aurangabad, Bihar'), 'Aurangabad, Bihar')
  assert.equal(getBackendCityName('Aurangabad'), 'Aurangabad')
})

test('filters support punctuation, locality and aliases while respecting the selected city', () => {
  assert.equal(findHospitals('', 'aurangabad')[0].hospitals.length, 8)
  assert.equal(findHospitals('Mumbai', 'K.E.M.')[0].hospitals[0][1], 'Parel')
  assert.equal(findHospitals('Jammu', 'Sarwal Chowk')[0].hospitals.length, 1)
  assert.deepEqual(findHospitals('New Delhi', 'Parel'), [])
  assert.equal(findHospitals('', '')[0].hospitals.length, 7)
  assert.equal(findHospitals('bengaluru-ka', 'Hebbal')[0].hospitals.length, 1)
  assert.equal(findHospitals('Unknown City', 'Fort').length, 0)
})
