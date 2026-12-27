import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  HEADER_TRACK_OPD_BUTTON_ID,
  OPD_TRACKER_HASH,
  OPD_TRACKER_HEADING_ID,
  buildOpdTrackerCloseTarget,
  buildOpdTrackerOpenTarget,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
} from './opdTrackerToggle.js'

const here = path.dirname(fileURLToPath(import.meta.url))

describe('opdTrackerToggle helpers', () => {
  it('matches only the static #opd-tracker-heading anchor', () => {
    assert.equal(isOpdTrackerHash('#opd-tracker-heading'), true)
    assert.equal(isOpdTrackerHash('#OPD-TRACKER-HEADING'), true)
    assert.equal(isOpdTrackerHash('  #opd-tracker-heading  '), true)
    assert.equal(isOpdTrackerHash(''), false)
    assert.equal(isOpdTrackerHash('#city-selector'), false)
    assert.equal(isOpdTrackerHash('#opd-tracker-heading?code=CG-0000-0000'), false)
  })

  it('pushes history only when opening from a closed state', () => {
    assert.equal(shouldPushOpdTrackerHistory(''), true)
    assert.equal(shouldPushOpdTrackerHistory('#city-selector'), true)
    assert.equal(shouldPushOpdTrackerHistory(OPD_TRACKER_HASH), false)
  })

  it('builds open and close route targets without any tracking code in URL', () => {
    assert.deepEqual(
      buildOpdTrackerOpenTarget({ pathname: '/hospitals', search: '?view=guest' }),
      {
        pathname: '/hospitals',
        search: '?view=guest',
        hash: '#opd-tracker-heading',
      }
    )
    assert.deepEqual(
      buildOpdTrackerCloseTarget({ pathname: '/home', search: '' }),
      {
        pathname: '/home',
        search: '',
        hash: '',
      }
    )
  })

  it('wires on-demand toggle, direct hash support, Close replace, and keyboard focus on GuestHospitalsPage and UserHomePage', () => {
    for (const rel of [
      '../pages/GuestHospitalsPage.jsx',
      '../pages/UserHomePage.jsx',
    ]) {
      const source = fs.readFileSync(path.join(here, rel), 'utf8')
      assert.ok(source.includes('isOpdTrackerHash(hash)'), rel)
      assert.ok(source.includes('{isTrackerOpen && ('), rel)
      assert.ok(source.includes('<OpdTokenTracker'), rel)
      assert.ok(source.includes('onClose={handleCloseTracker}'), rel)
      assert.ok(source.includes('onTrackOpdClick={handleOpenTracker}'), rel)
      assert.ok(source.includes('shouldPushOpdTrackerHistory(hash)'), rel)
      assert.ok(source.includes('replace: true'), rel)
      assert.ok(source.includes('HEADER_TRACK_OPD_BUTTON_ID'), rel)
      assert.ok(source.includes('OPD_TRACKER_HEADING_ID'), rel)
      assert.equal(source.includes('trackingCode'), false, rel)
    }

    const trackerSource = fs.readFileSync(
      path.join(here, '../components/OpdTokenTracker.jsx'),
      'utf8'
    )
    assert.ok(trackerSource.includes(`id="${OPD_TRACKER_HEADING_ID}"`))
    assert.ok(trackerSource.includes('tabIndex={-1}'))
    assert.ok(trackerSource.includes('onClose'))
    assert.ok(trackerSource.includes('aria-describedby="opd-tracking-code-help"'))

    const headerSource = fs.readFileSync(
      path.join(here, '../components/CareGridHeader.jsx'),
      'utf8'
    )
    assert.ok(headerSource.includes('id={HEADER_TRACK_OPD_BUTTON_ID}'))
    assert.equal(HEADER_TRACK_OPD_BUTTON_ID, 'header-track-opd-btn')
  })
})
