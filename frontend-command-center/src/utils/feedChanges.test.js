import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTopics, writeTopic } from './feedChanges.js'

test('server hints only refresh known topics after their value changes', () => {
  const first = { beds: 'a', queue: 'b', capacity: 'c' }
  assert.deepEqual(changedTopics(null, first), [])
  assert.deepEqual(changedTopics(first, null), [])
  assert.deepEqual(changedTopics(first, { ...first, beds: 'd', queue: 'e', account: 'x' }), ['beds', 'queue'])
})

test('only committed changes trigger the matching dashboard reads', () => {
  const post = (path, data) => writeTopic('/api/core/' + path, 'POST', data)
  assert.equal(post('hospitals/one/wards/icu/beds', { proposedBedNumbers: ['B'] }), null)
  assert.equal(post('hospitals/one/wards/icu/beds', { bedNumbers: ['B'] }), 'beds')
  assert.equal(post('hospitals/one/confirm-beds'), 'beds')
  assert.equal(post('beds/one/mark-ready'), 'beds')
  assert.equal(post('opd-queues/one/tokens'), 'queue')
  assert.equal(post('practice/ambulance'), 'trips')
  assert.equal(writeTopic('/api/core/city/capacity', 'PATCH'), 'capacity')
  assert.equal(writeTopic('/api/core/city/capacity', 'GET'), null)
  for (const path of ['public/tokens/lookup', 'auth/login', 'auth/refresh', 'auth/signup', 'hospitals/one/invitations']) {
    assert.equal(post(path), null)
  }
})
