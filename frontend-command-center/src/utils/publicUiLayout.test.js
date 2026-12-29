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
    assert.doesNotMatch(modalSource, /\btel:|getUserMedia|\bfetch\s*\(|sendBeacon|window\.location/i)
    assert.ok(modalSource.includes('No one is contacted'))
    assert.ok(modalSource.includes('End call'))
  })

  it('unifies HospitalsPage with one shared search bar, default real directory, and collapsible Explore simulated availability section', () => {
    const page = read('../pages/HospitalsPage.jsx')
    const routes = read('../App.jsx')
    assert.ok(routes.includes('<HospitalsPage signedIn />'))
    assert.ok(routes.includes('<HospitalsPage />'))
    assert.ok(page.includes('Find a hospital'))
    assert.equal(page.includes('directory-switch'), false, 'Remove technical Directory | Simulation toggle')
    assert.ok(page.includes('id="city-selector"'))
    assert.ok(page.includes('id="hospital-search"'))
    assert.ok(page.includes('Clear filters'))
    assert.ok(page.includes('focusSearchControl()'))
    assert.ok(page.includes('<HospitalDirectory'))
    assert.ok(page.includes('hideSearchControls'))
    assert.ok(page.includes('Explore simulated availability'))
    assert.ok(page.includes('aria-expanded={isSimulationOpen}'))
    assert.ok(page.includes('aria-controls="simulated-availability-panel"'))
    assert.ok(page.includes("new URLSearchParams(search).get('view') === 'simulation'"))
    assert.ok(page.includes('showAmbulance={isSimulationOpen && !hostedHome}'))
    assert.ok(
      page.indexOf('id="simulated-availability-toggle"') <
        page.indexOf('</section>'),
      'Keep Explore simulated availability toggle inside the compact search card'
    )
    assert.ok(
      page.indexOf('id="simulated-availability-panel"') <
        page.indexOf('<HospitalDirectory'),
      'Render expanded simulated availability directly below the search card above the directory'
    )
    assert.ok(page.indexOf('<AvailabilityBrowser') > page.indexOf('{isTrackerOpen && ('))
    assert.ok(page.includes('formatDirectoryCountLabel({'))
    assert.ok(page.includes('onExploreSimulation={hostedPortfolio ? null : handleExploreSimulationFromEmpty}'))
    assert.ok(page.includes('onClearSearch={handleClearSearchOnly}'))

    const css = read('../index.css')
    assert.equal(css.includes('.directory-switch'), false)
    assert.ok(css.includes('.caregrid-simulation-panel'))
    assert.ok(css.includes('.caregrid-sim-toggle-btn'))

    const dir = read('../components/HospitalDirectory.jsx')
    assert.ok(dir.includes('hideSearchControls'))
    assert.ok(dir.includes('Live availability unknown.'))
    assert.ok(dir.includes('Explore simulated availability'))
    assert.ok(dir.includes('Clear search'))
    const browser = read('../components/CityHospitalBrowser.jsx')
    assert.ok(browser.includes('hideSearchControls'))
    assert.ok(browser.includes('Pick a city in the City selector to view simulated beds'))
    assert.ok(browser.includes('formatSimulatedCountSummary({'))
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
    assert.ok(source.includes('Practice accounts only.'))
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

  it('shows clear simulation notice before hospital counts, hides raw phone-like strings, and avoids a dead location toggle', () => {
    const page = read('../pages/HospitalsPage.jsx')
    const notice = page.indexOf('Fictional simulation ·')
    assert.ok(notice >= 0 && notice < page.indexOf('<AvailabilityBrowser'))

    const browser = read('../components/CityHospitalBrowser.jsx')
    assert.ok(browser.includes('Contact unavailable'))
    assert.equal(browser.includes('hospital.emergencyPhone'), false)
    assert.equal(browser.includes('reporting live'), false)
    const focusHelper = read('./locationFocus.js')
    assert.ok(focusHelper.includes('Location options active'))
    assert.ok(focusHelper.includes('Location request active'))
    assert.ok(browser.includes('getLocationDisclosureState({'))
    assert.ok(browser.includes('hasForcedLocationOpen ? ('))
    assert.ok(browser.includes('locationToggleBtnRef'))
    assert.ok(browser.includes('focusLocationToggleRef'))
  })

  it('renders locationError outside the collapsed disclosure with Dismiss, wraps long hospital names, and restores filter-clear focus', () => {
    const browser = read('../components/CityHospitalBrowser.jsx')
    const errorIdx = browser.indexOf('{locationError && (')
    const panelIdx = browser.indexOf('{locationPanelExpanded && (')
    assert.ok(errorIdx !== -1 && panelIdx !== -1 && errorIdx < panelIdx)
    assert.ok(browser.includes('onClick={handleDismissLocationError}'))
    assert.ok(browser.includes('Dismiss'))
    const forcedBlock = browser.match(/const hasForcedLocationOpen =[\s\S]*?\n\s*const locationPanelExpanded/)
    assert.ok(forcedBlock && !forcedBlock[0].includes('locationError'))

    const css = read('../index.css')
    assert.ok(/\.caregrid-flex-text\s*\{[^}]*min-width:\s*0/.test(css))
    assert.ok(/\.caregrid-hospital-name\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css))

    const overview = read('../components/CityOverview.jsx')
    assert.ok(browser.includes('caregrid-flex-text'))
    assert.ok(browser.includes('caregrid-hospital-name'))
    assert.ok(overview.includes('caregrid-flex-text'))
    assert.ok(overview.includes('caregrid-hospital-name'))
    assert.equal(browser.includes('min-w-0'), false, 'Do not rely on nonexistent Bootstrap min-w-0')
    assert.equal(overview.includes('min-w-0'), false, 'Do not rely on nonexistent Bootstrap min-w-0')

    const directory = read('../components/HospitalDirectory.jsx')
    assert.ok(directory.includes('focusControlVisibly(queryInputRef.current)'))
    assert.ok(browser.includes('focusControlVisibly(searchInputRef.current)'))

    const bedGrid = read('../components/BedGrid.jsx')
    assert.ok(bedGrid.includes('searchInputRef.current?.focus({ preventScroll: true })'))
  })

  it('preserves search query on city narrowing, wraps 320px source metadata cleanly, and enforces 44px+ action targets', () => {
    const page = read('../pages/HospitalsPage.jsx')
    assert.ok(page.includes('function handleSharedCityChange(nextCity, { clearSearch = false } = {})'))
    assert.ok(page.includes("handleSharedCityChange('', { clearSearch: true })"))

    const browser = read('../components/CityHospitalBrowser.jsx')
    assert.equal(browser.includes('clearSearch: true'), false)
    assert.equal((browser.match(/clearSearch: false/g) || []).length, 3)

    const locationToggleMatch = browser.match(
      /<button[\s\S]*?ref=\{locationToggleBtnRef\}[\s\S]*?>/
    )
    assert.ok(locationToggleMatch)
    assert.ok(locationToggleMatch[0].includes('caregrid-action-btn'))
    assert.equal(locationToggleMatch[0].includes('py-0'), false)

    const refreshBtnMatch = browser.match(
      /<button[\s\S]*?onClick=\{\(\) => fetchSelectedCity\(selectedCity\)\}[\s\S]*?>/
    )
    assert.ok(refreshBtnMatch)
    assert.ok(refreshBtnMatch[0].includes('caregrid-action-btn'))
    assert.equal(refreshBtnMatch[0].includes('py-0'), false)

    const dir = read('../components/HospitalDirectory.jsx')
    assert.ok(dir.includes('onCityChange(nextValue, { clearSearch: false })'))
    const sourceMetaMatch = dir.match(
      /<div className="d-flex flex-wrap align-items-center column-gap-2 row-gap-1 small text-secondary[^"]*">[\s\S]*?<\/div>/
    )
    assert.ok(sourceMetaMatch)
    assert.ok(sourceMetaMatch[0].includes('caregrid-flex-text'))
    assert.ok(sourceMetaMatch[0].includes('mw-100'))
    assert.ok(sourceMetaMatch[0].includes('column-gap-2'))
    assert.ok(sourceMetaMatch[0].includes('row-gap-1'))
    assert.ok(sourceMetaMatch[0].includes('d-none d-sm-inline'))
    assert.equal(sourceMetaMatch[0].includes('flex-shrink-0'), false)
    assert.equal(sourceMetaMatch[0].includes('text-nowrap'), false)
    assert.equal(sourceMetaMatch[0].includes('overflow'), false)
    assert.equal(sourceMetaMatch[0].includes('truncate'), false)
  })
})
