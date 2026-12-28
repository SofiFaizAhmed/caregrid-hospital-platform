import assert from 'node:assert/strict'
import { test } from 'node:test'
import { directory, directoryCity, findHospitals } from './hospitalDirectory.js'

test('each of the six cities has a government source and unique name/locality pairs only', () => {
  assert.equal(directory.length, 6)
  assert.equal(directory.flatMap(group => group.hospitals).length, 40)
  for (const { source, hospitals } of directory) {
    const url = new URL(source)
    assert.equal(url.protocol, 'https:')
    assert.match(url.hostname, /\.(gov|nic)\.in$/)
    assert.equal(new Set(hospitals.map(([name]) => name)).size, hospitals.length)
    for (const entry of hospitals) {
      assert.equal(entry.length, 2)
      assert.ok(entry.every(text => typeof text === 'string' && text.trim()))
    }
  }
})

test('city selection keeps ambiguous or unsupported places open for a choice', () => {
  assert.equal(directoryCity('Aurangabad, Maharashtra'), 'Chhatrapati Sambhajinagar (Aurangabad)')
  assert.equal(directoryCity('Aurangabad'), '')
  assert.equal(directoryCity('Bangalore'), 'Bengaluru')
  assert.equal(directoryCity('Unknown'), '')
  assert.equal(directoryCity(''), '')
})

test('filters support punctuation, locality and aliases while respecting the selected city', () => {
  assert.equal(findHospitals('', 'aurangabad')[0].hospitals.length, 8)
  assert.equal(findHospitals('Mumbai', 'K.E.M.')[0].hospitals[0][1], 'Parel')
  assert.equal(findHospitals('Jammu', 'Sarwal Chowk')[0].hospitals.length, 1)
  assert.deepEqual(findHospitals('New Delhi', 'Parel'), [])
  assert.equal(findHospitals('', '')[0].hospitals.length, 7)
})
