export const DIRECTORY_REVIEWED_DATE = '27 December 2026'

// Public facts checked against the linked public directories on 27 Dec 2026.
// Keep these records separate from the practice API, which publishes fictional beds.
export const directory = [
  {
    cityId: 'bengaluru-ka',
    backendName: 'Bengaluru, Karnataka',
    city: 'Bengaluru',
    state: 'Karnataka',
    aliases: [
      'Bangalore',
      'Bengaluru, Karnataka',
      'Bangalore, Karnataka',
      'Bengaluru, KA',
      'Bengaluru (KA)',
      'Bangalore, KA',
      'Bangalore (KA)',
    ],
    source: 'https://bengaluruurban.nic.in/en/public-utility-category/hospitals/',
    hospitals: [
      ['Bangalore Baptist Hospital', 'Hebbal'],
      ['Bowring Hospital', 'Shivaji Nagar'],
      ['ESI Hospital', 'Rajajinagar'],
      ['Jayadeva Institute of Cardiology', 'Jayanagar'],
      ['K.C. General Hospital', 'Malleswaram'],
      ['Mallige Medical Centre', 'Crescent Road'],
      ['Manipal Hospital', 'HAL Airport Road'],
    ],
  },
  {
    cityId: 'chhatrapati-sambhajinagar-mh',
    backendName: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
    city: 'Chhatrapati Sambhajinagar (Aurangabad)',
    state: 'Maharashtra',
    aliases: [
      'Chhatrapati Sambhajinagar',
      'Chhatrapati Sambhajinagar, Maharashtra',
      'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      'Chhatrapati Sambhajinagar, MH',
      'Chhatrapati Sambhajinagar (MH)',
      'Aurangabad, Maharashtra',
      'Aurangabad (MH)',
      'Aurangabad, MH',
    ],
    source: 'https://chhatrapatisambhajinagar.maharashtra.gov.in/en/public-utility-category/hospitals/',
    hospitals: [
      ['AIMS Hospital', 'CIDCO, N-11'],
      ['Apex Superspeciality Hospital', 'Sanjay Nagar'],
      ['Asian Citicare Superspeciality Hospital', 'Jalna Road'],
      ['District Civil Hospital', 'Chikalthana'],
      ['Dr. Hedgewar Hospital', 'Garkheda'],
      ['GI-ONE Hospital', 'Vedant Nagar'],
      ['Government Cancer Hospital', 'Naralibag'],
      ['Government Medical College & Hospital', 'Jubilee Park'],
    ],
  },
  {
    cityId: 'jammu-jk',
    backendName: 'Jammu, Jammu and Kashmir',
    city: 'Jammu',
    state: 'Jammu and Kashmir',
    aliases: ['Jammu, Jammu and Kashmir', 'Jammu, J&K', 'Jammu, JK', 'Jammu (JK)'],
    source: 'https://jammu.nic.in/public-utility-category/hospitals/',
    hospitals: [
      ['Government Hospital Gandhi Nagar', 'Gandhi Nagar'],
      ['Government Hospital Sarwal', 'Sarwal Chowk'],
      ['Government Medical College Jammu', 'Bakshi Nagar'],
      ['Government SMGS Hospital', 'Shalamar'],
      ['Super Speciality Hospital, GMC Jammu', 'Resham Ghar Colony'],
    ],
  },
  {
    cityId: 'mumbai-mh',
    backendName: 'Mumbai, Maharashtra',
    city: 'Mumbai',
    state: 'Maharashtra',
    aliases: ['Mumbai, Maharashtra', 'Mumbai, MH', 'Mumbai (MH)'],
    source: 'https://mumbaicity.gov.in/en/public-utility-category/hospitals/',
    hospitals: [
      ['G. T. Hospital', 'Fort'],
      ['J J Hospital', 'Nagpada'],
      ['K E M Hospital', 'Parel'],
      ['Municipal Hospital', 'Kamathipura'],
      ['Saifee Hospital', 'Girgaon'],
      ['St George Hospital', 'Fort'],
    ],
  },
  {
    cityId: 'new-delhi',
    backendName: 'New Delhi',
    city: 'New Delhi',
    state: 'Delhi',
    aliases: ['New Delhi, Delhi', 'New Delhi (Delhi)'],
    source: 'https://health.delhi.gov.in/health/delhi-government-hospitals',
    hospitals: [
      ['Acharya Shree Bhikshu Hospital', 'Moti Nagar'],
      ['Ambedkar Nagar Hospital', 'Dakshinpuri'],
      ['Deen Dayal Upadhyay Hospital', 'Hari Nagar'],
      ['Dr. Baba Saheb Ambedkar Hospital', 'Rohini'],
      ['Dr. N.C. Joshi Memorial Hospital', 'Karol Bagh'],
      ['Indira Gandhi Hospital', 'Dwarka'],
      ['Lok Nayak Hospital', 'Delhi Gate'],
    ],
  },
  {
    cityId: 'srinagar-jk',
    backendName: 'Srinagar, Jammu and Kashmir',
    city: 'Srinagar',
    state: 'Jammu and Kashmir',
    aliases: ['Srinagar, Jammu and Kashmir', 'Srinagar, J&K', 'Srinagar, JK', 'Srinagar (JK)'],
    source: 'https://srinagar.nic.in/public-utility-category/hospitals/',
    hospitals: [
      ['Government Bone & Joint Hospital', 'Srinagar 190005'],
      ['Government Chest Disease Hospital', 'Srinagar 190001'],
      ['Government Children Hospital', 'Bemina'],
      ['Government Dental College & Hospital', 'Shereen Bagh'],
      ['Lal Ded Hospital', 'Srinagar 190001'],
      ['Shri Maharaja Hari Singh Hospital (SMHS)', 'Srinagar 190010'],
      ['Super Speciality Hospital', 'Srinagar 190010'],
    ],
  },
]

const normalized = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[.,()\s-]+/g, '')

function cleanText(text) {
  return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : ''
}

/**
 * Resolve a canonical cityId or state-qualified display name to a directory entry.
 * Unqualified "Aurangabad" and "Aurangabad, Bihar" (aurangabad-br) never match Maharashtra.
 */
export function resolveDirectoryEntry(input) {
  const key = normalized(input)
  if (!key) {
    return null
  }
  return (
    directory.find(({ cityId, backendName, city, state, aliases = [] }) =>
      [cityId, backendName, city, city + state, city.split(' (')[0], ...aliases].some(
        (candidate) => normalized(candidate) === key
      )
    ) || null
  )
}

export function resolveCanonicalCityId(input) {
  return resolveDirectoryEntry(input)?.cityId || ''
}

export function directoryCity(savedCity) {
  return resolveDirectoryEntry(savedCity)?.city || ''
}

/**
 * Map a directory city/cityId to the canonical backend display name expected by
 * CityHospitalBrowser's <select>, while leaving unknown/ambiguous values untouched.
 */
export function getBackendCityName(input) {
  const cleaned = cleanText(input)
  if (!cleaned) {
    return ''
  }
  return resolveDirectoryEntry(cleaned)?.backendName || cleaned
}

export const AMBIGUOUS_DIRECTORY_CITIES = Object.freeze({
  aurangabad: Object.freeze([
    Object.freeze({
      cityId: 'chhatrapati-sambhajinagar-mh',
      label: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      backendName: 'Chhatrapati Sambhajinagar (Aurangabad), Maharashtra',
      hasDirectoryListings: true,
    }),
    Object.freeze({
      cityId: 'aurangabad-br',
      label: 'Aurangabad, Bihar',
      backendName: 'Aurangabad, Bihar',
      hasDirectoryListings: false,
    }),
  ]),
})

export function getAmbiguousDirectoryChoices(input) {
  const key = normalized(input)
  return AMBIGUOUS_DIRECTORY_CITIES[key] || []
}

export function isAmbiguousDirectoryCity(input) {
  return getAmbiguousDirectoryChoices(input).length > 0
}

export function findHospitals(selectedCity, query) {
  const trimmedCity = cleanText(selectedCity)
  const matchedEntry = trimmedCity ? resolveDirectoryEntry(trimmedCity) : null
  if (trimmedCity && !matchedEntry) {
    return []
  }

  const term = normalized(query)
  return directory
    .filter((group) => !matchedEntry || group.cityId === matchedEntry.cityId)
    .map((group) => ({
      ...group,
      hospitals: group.hospitals.filter(([name, area]) =>
        [name, area, group.city, group.state, ...(group.aliases || [])].some((value) =>
          normalized(value).includes(term)
        )
      ),
    }))
    .filter((group) => group.hospitals.length)
}

/**
 * Format explicit directory result counts so real public listings can never be
 * confused with fictional simulated hospitals.
 */
export function formatDirectoryCountLabel({
  count = 0,
  cityCount = 0,
  isAmbiguous = false,
} = {}) {
  if (isAmbiguous) {
    return 'Choose a state to view hospital directory listings'
  }
  const safeCount = Number.isFinite(count) && count >= 0 ? count : 0
  const unit =
    safeCount === 1
      ? 'hospital directory listing'
      : 'hospital directory listings'
  if (cityCount > 1) {
    return `${safeCount} ${unit} across ${cityCount} cities`
  }
  return `${safeCount} ${unit}`
}

/**
 * Group matching real directory entries by city with one shared official source
 * link and review date per city heading (never repeated per hospital card).
 */
export function buildDirectoryCityGroups(selectedCity, query) {
  return findHospitals(selectedCity, query).map((group) => ({
    cityId: group.cityId,
    city: group.city,
    state: group.state,
    source: group.source,
    sourceLabel: `Official directory for ${group.city}`,
    reviewedDate: DIRECTORY_REVIEWED_DATE,
    hospitals: group.hospitals.map(([name, area]) => ({ name, area })),
  }))
}
