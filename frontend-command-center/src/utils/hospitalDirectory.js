// Public facts checked against the linked government directories on 27 Dec 2026.
// Keep these records separate from the practice API, which publishes fictional beds.
export const directory = [
  {
    city: 'Bengaluru', state: 'Karnataka', aliases: ['Bangalore'],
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
    city: 'Chhatrapati Sambhajinagar (Aurangabad)', state: 'Maharashtra',
    aliases: ['Aurangabad, Maharashtra', 'Chhatrapati Sambhajinagar, Maharashtra'],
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
    city: 'Jammu', state: 'Jammu and Kashmir',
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
    city: 'Mumbai', state: 'Maharashtra',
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
    city: 'New Delhi', state: 'Delhi',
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
    city: 'Srinagar', state: 'Jammu and Kashmir',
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

const normalized = (text) => text.toLowerCase().replace(/[.,()\s-]+/g, '')

export function directoryCity(savedCity) {
  const key = normalized(savedCity || '')
  return directory.find(({ city, state, aliases = [] }) =>
    [city, city + state, city.split(' (')[0], ...aliases].some(name => normalized(name) === key)
  )?.city || ''
}

export function findHospitals(selectedCity, query) {
  const term = normalized(query)
  return directory
    .filter(group => !selectedCity || group.city === selectedCity)
    .map(group => ({
      ...group,
      hospitals: group.hospitals.filter(([name, area]) =>
        [name, area, group.city, group.state, ...(group.aliases || [])]
          .some(value => normalized(value).includes(term))
      ),
    }))
    .filter(group => group.hospitals.length)
}
