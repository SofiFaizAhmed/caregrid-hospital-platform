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
  focusControlVisibly,
  isOpdTrackerHash,
  shouldPushOpdTrackerHistory,
  shouldRestoreTrackerFocus,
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

  it('wires on-demand toggle, direct hash support, Close replace, and keyboard focus on the shared hospital page', () => {
    const rel = '../pages/HospitalsPage.jsx'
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
    assert.ok(source.includes('shouldRestoreTrackerFocus({'))
    assert.ok(source.includes('focusControlVisibly(document.getElementById(HEADER_TRACK_OPD_BUTTON_ID))'))
  })

  it('focusControlVisibly calls focus without preventScroll and scrolls nearest into view safely', () => {
    const calls = []
    const el = {
      focus(...args) {
        calls.push(['focus', args])
      },
      scrollIntoView(options) {
        calls.push(['scrollIntoView', options])
      },
    }
    assert.equal(focusControlVisibly(el), true)
    assert.deepEqual(calls, [
      ['focus', []],
      ['scrollIntoView', { block: 'nearest' }],
    ])

    // Works without scrollIntoView method
    let focusedOnly = false
    assert.equal(focusControlVisibly({ focus() { focusedOnly = true } }), true)
    assert.equal(focusedOnly, true)

    // Null-safe and non-focusable-safe
    assert.equal(focusControlVisibly(null), false)
    assert.equal(focusControlVisibly(undefined), false)
    let scrolledOnly = false
    assert.equal(
      focusControlVisibly({ scrollIntoView() { scrolledOnly = true } }),
      false
    )
    assert.equal(scrolledOnly, true)
  })

  it('restores focus on Browser Back only when closing from inside the tracker or when focus dropped to body', () => {
    const body = { tagName: 'BODY' }
    const citySelect = { id: 'city-selector' }

    // Initial mount / unrelated nav while staying closed -> never steal focus
    assert.equal(
      shouldRestoreTrackerFocus({
        wasOpen: false,
        isOpen: false,
        activeElement: body,
        bodyElement: body,
        focusWasInsideTracker: false,
      }),
      false
    )
    // Staying open -> never steal focus
    assert.equal(
      shouldRestoreTrackerFocus({
        wasOpen: true,
        isOpen: true,
        activeElement: body,
        bodyElement: body,
        focusWasInsideTracker: true,
      }),
      false
    )
    // User pressed Back while focus was inside the unmounting tracker -> browser dropped to body -> restore
    assert.equal(
      shouldRestoreTrackerFocus({
        wasOpen: true,
        isOpen: false,
        activeElement: body,
        bodyElement: body,
        focusWasInsideTracker: true,
      }),
      true
    )
    // Active element is null -> restore
    assert.equal(
      shouldRestoreTrackerFocus({
        wasOpen: true,
        isOpen: false,
        activeElement: null,
        bodyElement: body,
        focusWasInsideTracker: false,
      }),
      true
    )
    // User already moved focus to #city-selector before Back -> DO NOT steal focus
    assert.equal(
      shouldRestoreTrackerFocus({
        wasOpen: true,
        isOpen: false,
        activeElement: citySelect,
        bodyElement: body,
        focusWasInsideTracker: false,
      }),
      false
    )
  })
})
