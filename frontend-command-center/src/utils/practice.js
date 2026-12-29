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

export function canRequestHostedTrip(site, stale) {
  return !stale && site?.publicStatusPaused === false && typeof site.id === 'string' && site.id.startsWith('sample-') &&
    Number.isInteger(site.practiceDesks) && site.practiceDesks > 0
}

export const practiceCities = directory.map(group => ({
  ...group, name: group.backendName, shortId: practiceSites.find(s => s.cityId === group.cityId)?.id.slice(0, 3),
}))

export function getPracticeRows(groups, coordinates, hospitals) {
  const byCode = new Map(hospitals.map(item => [item.id, item]))
  return groups.flatMap(group => group.hospitals.map(([name, area]) => {
    const site = practiceSites.find(s => s.cityId === group.cityId && s.name === name)
    const data = site && byCode.get(site.id)
    const distance = coordinates && site ? calculateHaversineKm(coordinates, site) : null
    return { name, area, group, site, distance, data: data?.name === name ? data : null }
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
