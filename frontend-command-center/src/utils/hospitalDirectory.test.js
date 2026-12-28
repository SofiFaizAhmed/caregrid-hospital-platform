import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DIRECTORY_REVIEWED_DATE,
  buildDirectoryCityGroups,
  directory,
  directoryCity,
  findHospitals,
  formatDirectoryCountLabel,
  getAmbiguousDirectoryChoices,
  getBackendCityName,
  isAmbiguousDirectoryCity,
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
  assert.equal(isAmbiguousDirectoryCity('Aurangabad'), true)
  assert.equal(isAmbiguousDirectoryCity('  aurangabad  '), true)
  assert.equal(isAmbiguousDirectoryCity('Aurangabad, Maharashtra'), false)
  assert.equal(isAmbiguousDirectoryCity('Aurangabad, Bihar'), false)

  const choices = getAmbiguousDirectoryChoices('Aurangabad')
  assert.deepEqual(
    choices.map((c) => c.cityId),
    ['chhatrapati-sambhajinagar-mh', 'aurangabad-br']
  )
  assert.equal(choices[0].hasDirectoryListings, true)
  assert.equal(choices[1].hasDirectoryListings, false)

  const here = path.dirname(fileURLToPath(import.meta.url))
  const dirSource = fs.readFileSync(
    path.join(here, '../components/HospitalDirectory.jsx'),
    'utf8'
  )
  assert.ok(dirSource.includes('getAmbiguousDirectoryChoices(effectiveCity)'))
  assert.ok(dirSource.includes('Show all cities'))
  assert.ok(dirSource.includes('Multiple cities match'))
  assert.ok(dirSource.includes('onFocusCity'))
  assert.ok(dirSource.includes('onFocusSearch'))
  assert.ok(dirSource.includes('focusControlVisibly(citySelectRef.current)'))
  assert.ok(dirSource.includes('focusControlVisibly(queryInputRef.current)'))
  assert.ok(dirSource.includes('0 hospital directory listings for'))
})

test('formats explicit directory counts, returns 0 for fictional hospital names, and emits one source link per city', () => {
  assert.equal(
    formatDirectoryCountLabel({ count: 40, cityCount: 6 }),
    '40 hospital directory listings across 6 cities'
  )
  assert.equal(
    formatDirectoryCountLabel({ count: 8, cityCount: 1 }),
    '8 hospital directory listings'
  )
  assert.equal(
    formatDirectoryCountLabel({ count: 1, cityCount: 1 }),
    '1 hospital directory listing'
  )
  assert.equal(
    formatDirectoryCountLabel({ count: 0, cityCount: 0 }),
    '0 hospital directory listings'
  )
  assert.equal(
    formatDirectoryCountLabel({ count: 0, cityCount: 0, isAmbiguous: true }),
    'Choose a state to view hospital directory listings'
  )

  // Fictional simulation hospital names never appear in real directory results
  assert.deepEqual(findHospitals('', 'City General Hospital'), [])
  assert.deepEqual(findHospitals('New Delhi', 'City General Hospital'), [])

  // Grouped directory emits exactly one shared official source link + review date per city
  const groups = buildDirectoryCityGroups('', '')
  assert.equal(groups.length, 6)
  assert.equal(groups.reduce((sum, g) => sum + g.hospitals.length, 0), 40)
  for (const group of groups) {
    assert.equal(group.reviewedDate, DIRECTORY_REVIEWED_DATE)
    assert.match(group.source, /^https:\/\/.+\.(gov|nic)\.in\//)
    assert.ok(group.sourceLabel.includes(group.city))
    assert.equal(group.hospitals.every((h) => !('source' in h)), true)
  }

  const here = path.dirname(fileURLToPath(import.meta.url))
  const dirSource = fs.readFileSync(
    path.join(here, '../components/HospitalDirectory.jsx'),
    'utf8'
  )
  const sourceLinks = dirSource.match(/href=\{group\.source\}/g) || []
  assert.equal(sourceLinks.length, 1, 'Expected one source link rendered per city heading')
  assert.equal(dirSource.indexOf('href={group.source}') < dirSource.indexOf('group.hospitals.map'), true)
  assert.equal(/verified by caregrid|government-owned/i.test(dirSource), false)
  assert.ok(dirSource.includes('Public directory listing · Live availability unknown.'))
  assert.ok(dirSource.includes('Boolean(trimmedQuery)'))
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
