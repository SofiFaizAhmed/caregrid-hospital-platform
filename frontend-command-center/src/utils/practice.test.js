import assert from 'node:assert/strict'
import test from 'node:test'
import { directory, findHospitals } from './hospitalDirectory.js'
import { practiceSites } from './practiceSites.js'
import { accountChoices, getPracticeRows, localPractice, practiceNumber, practiceTripsEnabled } from './practice.js'
import { changePracticeTrip, fetchPracticeTrips } from '../services/api.js'

test('practice numbers are masked and distinct for every listed hospital', () => {
  const numbers = practiceSites.map(site => practiceNumber(site.id))
  assert.equal(new Set(numbers).size, practiceSites.length)
  for (const number of numbers) assert.match(number, /^\+91 XXXXX \d{5}$/)
  assert.equal(practiceNumber('unknown'), '+91 XXXXX 00000')
})

test('the private preview requires explicit development settings', () => {
  assert.equal(localPractice, false)
  assert.equal(practiceTripsEnabled, false)
})

test('practice trip status is private, uncached and scoped to the chosen hospital', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const signal = new AbortController().signal
  await fetchPracticeTrips('test', null, signal)
  await fetchPracticeTrips('test', 'first', signal)
  const [[visitor, options], [admin]] = request.mock.calls.map(c => c.arguments)
  assert.equal(new URL(visitor).search, '')
  assert.equal(new URL(admin).search, '?hospitalCode=first')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.headers.Authorization, 'Bearer test')
  assert.equal(options.signal, signal)
})

test('a trip update sends the request identifier in the body and surfaces a stale update', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: 'Refresh status.' }, { status: 409 }))
  const update = { action: 'accept', hospitalCode: 'first', tripId: 'example' }
  await assert.rejects(changePracticeTrip('test', update), { status: 409, message: 'Refresh status.' })
  const [url, options] = request.mock.calls[0].arguments
  assert.equal(new URL(url).pathname, '/api/core/practice/ambulance')
  assert.equal(new URL(url).search, '')
  assert.equal(options.method, 'POST')
  assert.deepEqual(JSON.parse(options.body), update)
  assert.equal(request.mock.calls.length, 1)
})

test('every directory entry has one stable site, two staff choices and a city manager', () => {
  const rows = getPracticeRows(directory, null, [])
  assert.equal(rows.length, 40)
  assert.equal(practiceSites.length, rows.length)
  assert.equal(new Set(rows.map(r => r.site.id)).size, 40)
  assert.equal(new Set(accountChoices('staff').map(([key]) => key)).size, 80)
  assert.equal(new Set(accountChoices('admin').map(([key]) => key)).size, 6)
  for (const row of rows) {
    assert.equal(row.site.cityId, row.group.cityId)
    assert.equal(row.site.name, row.name)
    assert.equal(row.distance, null)
  }
})

test('sorting uses mapped distances and only joins matching IDs and names', () => {
  const groups = findHospitals('chhatrapati-sambhajinagar-mh', '')
  const target = practiceSites.find(s => s.id === 'csn01')
  const rows = getPracticeRows(groups, target, [{ id: 'csn01', name: 'Wrong facility' }])
  assert.equal(rows[0].distance, 0)
  assert.equal(rows[0].name, 'AIMS Hospital')
  assert.equal(rows[0].data, null)
  assert.equal(rows.at(-1).distance, null)
  const sample = { id: target.id, name: target.name, publicStatusPaused: true }
  const filtered = getPracticeRows(findHospitals(groups[0].cityId, 'CIDCO'), null, [sample])
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].data, sample)
})
