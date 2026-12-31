import assert from 'node:assert/strict'
import test from 'node:test'
import { directory, findHospitals } from './hospitalDirectory.js'
import { practiceSites } from './practiceSites.js'
import { canRequestHostedTrip, hostedListing, hostedPortfolio, practiceAccount, practiceQueue, getPracticeRows, localPractice, practiceNumber, practiceTripsEnabled, quickPractice } from './practice.js'
import { changePracticeTrip, fetchPracticeTrips, loginPracticeAccount, loginStaff } from '../services/api.js'

test('practice numbers are masked and distinct for every listed hospital', () => {
  const numbers = practiceSites.map(site => practiceNumber(site.id))
  assert.equal(new Set(numbers).size, practiceSites.length)
  for (const number of numbers) assert.match(number, /^\+91 XXXXX \d{5}$/)
  assert.equal(practiceNumber('unknown'), '+91 XXXXX 00000')
})

test('the private preview requires explicit development settings', () => {
  assert.equal(localPractice, false)
  assert.equal(hostedPortfolio, false)
  assert.equal(practiceTripsEnabled, false)
  assert.equal(quickPractice, false)
})

test('queue estimates separate empty, unavailable, and paused reports', () => {
  const site = { practiceDesks: 2, practiceWaiting: 1, avgOpdWaitMins: 5, publicStatusPaused: false }
  assert.deepEqual(practiceQueue(site), { summary: '1 waiting · 2 desks', estimate: 'Est. 5 min' })
  assert.deepEqual(practiceQueue({ ...site, practiceWaiting: 0, avgOpdWaitMins: 0 }),
    { summary: '2 desks', estimate: 'No one waiting' })
  assert.equal(practiceQueue({ ...site, publicStatusPaused: true }), null)
  assert.equal(practiceQueue({ ...site, practiceWaiting: undefined }), null)
  assert.equal(practiceQueue({ ...site, avgOpdWaitMins: null }), null)
  assert.equal(practiceQueue(null), null)
})

test('only fresh, configured fictional sites can start a hosted practice trip', () => {
  const site = { id: 'sample-hosp-001', practiceDesks: 1, publicStatusPaused: false }
  assert.equal(canRequestHostedTrip(site, false), true)
  assert.equal(canRequestHostedTrip(site, true), false)
  assert.equal(canRequestHostedTrip({ ...site, publicStatusPaused: true }, false), false)
  assert.equal(canRequestHostedTrip({ ...site, id: 'csn01' }, false), false)
  assert.equal(canRequestHostedTrip({ id: site.id }, false), false)
  assert.equal(canRequestHostedTrip(null, false), false)
})

test('a normal build cannot submit a shortcut login', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  await assert.rejects(loginPracticeAccount('visitor'), /local preview/)
  assert.equal(request.mock.calls.length, 0)
})

test('password sign-in uses the normal API without requesting a role', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ access: 'example', refresh: 'example' }))
  await loginStaff('example', 'sample')
  const [url, options] = request.mock.calls[0].arguments
  assert.equal(new URL(url).pathname, '/api/core/auth/login')
  assert.equal(options.cache, 'no-store')
  assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(), ['password', 'username'])
})

test('practice selection changes scope when changing cities and roles', () => {
  const city = 'chhatrapati-sambhajinagar-mh'
  assert.equal(practiceAccount('user'), 'visitor')
  assert.equal(practiceAccount('admin', city), 'admin_csn')
  assert.equal(practiceAccount('staff', city, 'csn01', 'doctor'), 'doctor_csn01')
  assert.equal(practiceAccount('staff', city, 'blr01', 'nurse'), null)
  assert.equal(practiceAccount('staff', city, 'csn01', 'admin'), null)
  assert.equal(practiceAccount('admin', 'unknown'), null)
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
  const accounts = practiceSites.flatMap(s => ['nurse', 'doctor'].map(role =>
    practiceAccount('staff', s.cityId, s.id, role)))
  assert.equal(new Set(accounts).size, 80)
  assert.equal(new Set(directory.map(c => practiceAccount('admin', c.cityId))).size, 6)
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

test('both hosted pages match all six city catalogues to stable practice records', () => {
  const records = [['blr-', 7], ['csn-', 8], ['jmu-', 5], ['mum-', 6], ['', 7], ['sgr-', 7]]
    .flatMap(([city, size]) => Array.from({ length: size }, (_, i) => ({
      id: 'sample-hosp-' + city + '00' + (i + 1), name: 'Fictional site', practiceDesks: 1,
      publicStatusPaused: false,
    }))).reverse()
  const rows = getPracticeRows(directory, null, records, true)
  assert.equal(rows.length, 40)
  assert.equal(new Set(rows.map(row => row.data.id)).size, 40)
  for (const { name, area, group, data } of rows) {
    assert.deepEqual(hostedListing(data.id, group.cityId, true), { name, area, cityId: group.cityId })
    assert.equal(canRequestHostedTrip(data, false), true)
  }
  const city = 'chhatrapati-sambhajinagar-mh'
  const aurangabad = getPracticeRows(findHospitals(city, ''), null, records, true)
  assert.equal(aurangabad.length, 8)
  const aims = getPracticeRows(findHospitals(city, 'AIMS'), null, records, true)
  assert.equal(aims.length, 1)
  assert.equal(aims[0].data.id, 'sample-hosp-csn-001')
  assert.equal(hostedListing(aims[0].data.id, 'new-delhi', true), null)
  assert.equal(hostedListing(aims[0].data.id, city, false), null)
  const incomplete = getPracticeRows(findHospitals(city, ''), null, [aims[0].data], true)
  assert.equal(incomplete.filter(r => !r.data).length, 7)
})
