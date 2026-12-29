import { directory } from './hospitalDirectory.js'
import { practiceSites } from './practiceSites.js'
import { calculateHaversineKm } from './nearbyDistance.js'

// The preview launcher sets both flags and only listens on the loopback interface.
export const localPractice = Boolean(
  import.meta.env?.DEV && import.meta.env.VITE_LOCAL_PRACTICE === 'true' &&
  window.location.hostname === '127.0.0.1'
)

export const practiceTripsEnabled = localPractice && import.meta.env?.VITE_PRACTICE_TRIPS === 'true'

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

export function accountChoices(portal) {
  if (portal === 'user') return [['visitor', 'Visitor · Aurangabad, Maharashtra']]
  if (portal === 'admin') return practiceCities.map(c => ['admin_' + c.shortId, c.backendName])
  return practiceCities.flatMap(city => practiceSites.filter(s => s.cityId === city.cityId)
    .flatMap(s => ['nurse', 'doctor'].map(role =>
      [role + '_' + s.id, city.city + ' · ' + s.name + ' · ' + role])))
}
