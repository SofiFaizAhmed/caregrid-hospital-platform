import { directory } from './hospitalDirectory.js'
import { practiceSites } from './practiceSites.js'
import { calculateHaversineKm } from './nearbyDistance.js'

// The literal DEV check lets Vite remove local screens from the hosted bundle.
// Node's unit test runner has no import.meta.env.
export const localPractice = import.meta.env && import.meta.env.DEV
  ? import.meta.env.VITE_LOCAL_PRACTICE === 'true' && window.location.hostname === '127.0.0.1'
  : false

export const hostedPortfolio = import.meta.env && import.meta.env.PROD
  ? import.meta.env.VITE_HOSTED_PORTFOLIO === 'true'
  : false
export const practiceTripsEnabled = hostedPortfolio || (localPractice && import.meta.env?.VITE_PRACTICE_TRIPS === 'true')
export const quickPractice = localPractice && import.meta.env?.VITE_QUICK_PRACTICE === 'true'

// A missing or paused feed is different from an open queue with no one waiting.
export function practiceQueue(site) {
  const desks = site?.practiceDesks
  const waiting = site?.practiceWaiting
  const minutes = site?.avgOpdWaitMins
  if (site?.publicStatusPaused !== false || !Number.isInteger(desks) || desks < 1 ||
      !Number.isInteger(waiting) || waiting < 0 || !Number.isInteger(minutes) || minutes < 0) {
    return null
  }
  const deskLabel = `${desks} ${desks === 1 ? 'desk' : 'desks'}`
  return {
    summary: waiting === 0 ? deskLabel : `${waiting} waiting · ${deskLabel}`,
    estimate: waiting === 0 ? 'No one waiting' : `Est. ${minutes} min`,
  }
}

export function canRequestHostedTrip(site, stale) {
  return !stale && site?.publicStatusPaused === false && typeof site.id === 'string' && site.id.startsWith('sample-') &&
    Number.isInteger(site.practiceDesks) && site.practiceDesks > 0
}

export const practiceCities = directory.map(group => ({
  ...group, name: group.backendName, shortId: practiceSites.find(s => s.cityId === group.cityId)?.id.slice(0, 3),
}))

// A stable practice ID ties each directory label to one fictional record.
// Delhi's original records use the unprefixed sample-hosp-NNN convention.
function hostedCode(id) {
  const prefix = id.slice(0, 3)
  return 'sample-hosp-' + (prefix === 'del' ? '' : prefix + '-') + id.slice(3).padStart(3, '0')
}

const hostedLabels = new Map(practiceSites.map(site => {
  const city = directory.find(group => group.cityId === site.cityId)
  const entry = city?.hospitals.find(([name]) => name === site.name)
  return [hostedCode(site.id), entry && { name: entry[0], area: entry[1], cityId: site.cityId }]
}))

export function hostedListing(code, cityId, hosted = hostedPortfolio) {
  const label = hosted && hostedLabels.get(code)
  return label && (!cityId || label.cityId === cityId) ? label : null
}

export function getPracticeRows(groups, coordinates, hospitals, hosted = hostedPortfolio) {
  const byCode = new Map(hospitals.map(item => [item.id, item]))
  return groups.flatMap(group => group.hospitals.map(([name, area]) => {
    const site = practiceSites.find(s => s.cityId === group.cityId && s.name === name)
    const data = site && byCode.get(hosted ? hostedCode(site.id) : site.id)
    const label = hosted ? hostedListing(data?.id, group.cityId, hosted) : data
    const distance = coordinates && site ? calculateHaversineKm(coordinates, site) : null
    return { name, area, group, site, distance, data: label?.name === name ? data : null }
  })).sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
}

// Use the full catalogue so filtering and distance sorting never change the displayed line.
export function practiceNumber(siteId) {
  const line = practiceSites.findIndex(site => site.id === siteId) + 1
  return '+91 XXXXX ' + String(line).padStart(5, '0')
}

export function practiceAccount(portal, cityId, siteId, role) {
  if (portal === 'user') return 'visitor'
  const city = practiceCities.find(c => c.cityId === cityId)
  if (!city?.shortId) return null
  if (portal === 'admin') return 'admin_' + city.shortId
  if (portal !== 'staff' || !['doctor', 'nurse'].includes(role)) return null
  const site = practiceSites.find(s => s.id === siteId && s.cityId === cityId)
  return site ? role + '_' + site.id : null
}
