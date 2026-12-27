import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf8')

describe('public UI simplification layout invariants', () => {
  it('keeps CareGridHeader to one wordmark, quiet Track OPD, single Sign in, and simulated-only Ambulance (Demo)', () => {
    const source = read('../components/CareGridHeader.jsx')
    const logoImgs = source.match(/<img\b/g) || []
    assert.equal(logoImgs.length, 1, 'Expected exactly one CareGrid logo image')
    assert.ok(source.includes('/brand/caregrid.svg'))
    assert.ok(source.includes('Track OPD'))
    assert.ok(source.includes('Sign in'))
    assert.ok(source.includes('Ambulance (Demo)'))
    assert.equal(source.includes('Create account'), false)
    assert.equal(source.includes('tel:'), false)

    const modalSource = read('../components/AmbulanceDemoModal.jsx')
    assert.equal(/href\s*=\s*[{"'`]tel:/i.test(modalSource), false)
    assert.equal(/window\.open/i.test(modalSource), false)
  })

  it('keeps GuestHospitalsPage and UserHomePage leading with Find a hospital and compact greetings', () => {
    const guest = read('../pages/GuestHospitalsPage.jsx')
    const home = read('../pages/UserHomePage.jsx')

    assert.ok(guest.includes('Find a hospital'))
    assert.ok(home.includes('Find a hospital'))
    assert.equal(home.includes('Wishing you a healthy day'), false)
    assert.equal(guest.includes('opdTrackerToggle.js') && guest.indexOf('<CityHospitalBrowser') > guest.indexOf('{isTrackerOpen && ('), true)
    assert.equal(home.includes('opdTrackerToggle.js') && home.indexOf('<CityHospitalBrowser') > home.indexOf('{isTrackerOpen && ('), true)
  })

  it('keeps CityHospitalBrowser compact with location disclosure, consistent hospital list, and zero hardcoded example city', () => {
    const source = read('../components/CityHospitalBrowser.jsx')
    assert.ok(source.includes('id="city-selector"'))
    assert.ok(source.includes('id="city-location-controls"'))
    assert.ok(source.includes('aria-expanded={locationPanelExpanded}'))
    assert.ok(source.includes('Use My Location'))
    assert.ok(source.includes('Try Sample Location'))
    assert.ok(source.includes('Available / Total'))
    assert.ok(source.includes('caregrid-bed-grid'))
    assert.ok(source.includes('Last checked:'))
    assert.ok(source.includes('Hospital data updated:'))
    assert.ok(source.includes('list-group list-group-flush'))
    assert.equal(source.includes('City General'), false)
    assert.equal(source.includes('Central District'), false)
    assert.equal(source.includes('gap-x-'), false, 'Use Bootstrap column-gap-* utilities')
  })

  it('keeps OpdTokenTracker to one tracking hint and aligned controls', () => {
    const source = read('../components/OpdTokenTracker.jsx')
    const hintMatches = source.match(/private code on your receipt/gi) || []
    assert.equal(hintMatches.length, 1, 'Expected exactly one tracking hint')
    assert.ok(source.includes('flex-column flex-sm-row align-items-stretch'))
    assert.ok(source.includes('Close'))
  })

  it('keeps LoginPage compact with single logo, single h1, WAI-ARIA tablist, fictional warning, and intact security guards', () => {
    const source = read('../pages/LoginPage.jsx')
    assert.equal(source.includes('CareNetworkIllustration'), false)
    assert.equal(source.includes('caregrid-hero-panel'), false)
    assert.equal(source.includes('<img'), false, 'Logo renders once via CareGridHeader only')

    const h1Matches = source.match(/<h1\b/g) || []
    assert.equal(h1Matches.length, 1, 'Expected exactly one heading h1 on LoginPage')
    assert.ok(source.includes('role="tablist"'))
    assert.ok(source.includes('role="tab"'))
    assert.ok(source.includes('cancelPendingLogin()'))
    assert.ok(source.includes('Fictional demo data only.'))
    assert.ok(source.includes('caregrid-auth-card'))
    assert.equal(source.includes('btn-group w-100'), false, 'Use quiet link instead of competing button group')

    const signupPage = read('../pages/SignupPage.jsx')
    assert.ok(signupPage.includes('/login?portal=user&mode=signup'))
  })

  it('scales desktop typography and auth card cleanly without CSS zoom or transform scale', () => {
    const css = read('../index.css')
    assert.equal(/\bzoom\s*:/i.test(css), false, 'Must not use artificial CSS zoom')
    assert.equal(
      /transform\s*:\s*scale/i.test(css),
      false,
      'Must not use artificial transform: scale(...)'
    )

    const desktopMediaStart = css.indexOf('@media (min-width: 768px)')
    assert.ok(desktopMediaStart !== -1, 'Expected @media (min-width: 768px) block')
    const desktopSlice = css.slice(desktopMediaStart)

    const maxWidthMatch = desktopSlice.match(
      /\.caregrid-auth-card\s*\{[^}]*max-width\s*:\s*([0-9.]+)(rem|px)/
    )
    assert.ok(maxWidthMatch, 'Expected desktop .caregrid-auth-card max-width')
    const numeric = Number(maxWidthMatch[1])
    const px = maxWidthMatch[2] === 'rem' ? numeric * 16 : numeric
    assert.ok(px >= 520 && px <= 560, `Expected 520–560px desktop auth card, got ${px}px`)

    assert.ok(/\.caregrid-header-logo\s*\{[^}]*height:\s*3[234]px/.test(desktopSlice))
    assert.ok(/\.caregrid-header-logo\s*\{[^}]*height:\s*26px/.test(css.slice(0, desktopMediaStart)))
    assert.ok(/min-height:\s*4[678]px/.test(desktopSlice))
    assert.ok(/font-size:\s*1rem/.test(desktopSlice))
  })

  it('fits default /login inside shorter laptop viewports without !important Bootstrap blockers', () => {
    const loginSource = read('../pages/LoginPage.jsx')
    assert.ok(loginSource.includes('caregrid-auth-shell'))
    assert.ok(loginSource.includes('caregrid-auth-card-body'))
    assert.ok(loginSource.includes('caregrid-auth-tablist'))
    assert.ok(loginSource.includes('caregrid-auth-intro'))
    assert.ok(loginSource.includes('caregrid-auth-guest'))
    assert.ok(loginSource.includes('caregrid-auth-demo-note'))
    for (const blocked of ['py-md-5', 'p-md-5', 'mb-md-4', 'mt-md-4']) {
      assert.equal(loginSource.includes(blocked), false, `Remove Bootstrap !important ${blocked} from LoginPage`)
    }

    const css = read('../index.css')
    const shortMatch = css.match(
      /@media\s*\(min-width:\s*768px\)\s*and\s*\(max-height:\s*820px\)\s*\{([\s\S]*?)\n\}/
    )
    assert.ok(shortMatch, 'Expected short-laptop @media (min-width: 768px) and (max-height: 820px) block')
    const shortSlice = shortMatch[1]
    assert.ok(/\.caregrid-auth-shell\s*\{[^}]*padding:\s*1rem/.test(shortSlice))
    assert.ok(/\.caregrid-auth-card-body\s*\{[^}]*padding:\s*1\.25rem/.test(shortSlice))
    assert.equal(/\boverflow\s*:\s*hidden/i.test(css), false)
    assert.equal(/\boverflow-x-hidden\b/i.test(loginSource), false)
    assert.equal(/(^|\s)(max-)?height\s*:/im.test(shortSlice), false, 'Must not clamp card height')
  })

  it('shows clear demo notice before hospital counts, hides raw phone-like strings, and avoids a dead location toggle', () => {
    const notice = 'Fictional demo · Simulated bed counts and waits'
    for (const rel of ['../pages/GuestHospitalsPage.jsx', '../pages/UserHomePage.jsx']) {
      const page = read(rel)
      const noticeIdx = page.indexOf(notice)
      const browserIdx = page.indexOf('<CityHospitalBrowser')
      assert.ok(noticeIdx !== -1 && browserIdx !== -1 && noticeIdx < browserIdx, rel)
    }

    const browser = read('../components/CityHospitalBrowser.jsx')
    assert.ok(browser.includes('Demo contact unavailable'))
    assert.equal(browser.includes('hospital.emergencyPhone'), false)
    assert.equal(browser.includes('reporting live'), false)
    assert.ok(browser.includes('Location options active'))
    assert.ok(browser.includes('Location request active'))
    assert.ok(browser.includes('hasForcedLocationOpen ? ('))
    assert.ok(browser.includes('locationToggleBtnRef'))
    assert.ok(browser.includes('focusLocationToggleRef'))
  })
})
