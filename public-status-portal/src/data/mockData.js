/**
 * Simulated CareGrid public portal data matching the production API contracts
 * documented in AGENTS.md. Contains zero patient PII.
 */

// Matches GET /api/core/public/city-availability
export const cityAvailability = {
  updatedAt: '2026-12-18T18:00:00Z',
  hospitals: [
    {
      id: 'hosp-001',
      name: 'City General Hospital',
      area: 'Central District',
      distanceKm: 2.4,
      emergencyPhone: 'Contact unavailable',
      beds: {
        icu: { available: 6, total: 20 },
        hdu: { available: 6, total: 15 },
        general: { available: 28, total: 120 },
      },
      avgOpdWaitMins: 22,
      status: 'NORMAL',
    },
    {
      id: 'hosp-002',
      name: 'Northside Trauma & Care Center',
      area: 'North District',
      distanceKm: 4.8,
      emergencyPhone: 'Contact unavailable',
      beds: {
        icu: { available: 3, total: 15 },
        hdu: { available: 4, total: 12 },
        general: { available: 19, total: 95 },
      },
      avgOpdWaitMins: 38,
      status: 'HIGH_LOAD',
    },
    {
      id: 'hosp-003',
      name: 'East Metro Medical Institute',
      area: 'East District',
      distanceKm: 6.1,
      emergencyPhone: 'Contact unavailable',
      beds: {
        icu: { available: 0, total: 18 },
        hdu: { available: 2, total: 14 },
        general: { available: 11, total: 110 },
      },
      avgOpdWaitMins: 54,
      status: 'DIVERSION',
    },
    {
      id: 'hosp-004',
      name: 'Westridge Civil Hospital',
      area: 'West District',
      distanceKm: 5.3,
      emergencyPhone: 'Contact unavailable',
      beds: {
        icu: { available: 8, total: 24 },
        hdu: { available: 9, total: 20 },
        general: { available: 42, total: 150 },
      },
      avgOpdWaitMins: 18,
      status: 'NORMAL',
    },
    {
      id: 'hosp-005',
      name: 'South Park Specialty Hospital',
      area: 'South District',
      distanceKm: 7.5,
      emergencyPhone: 'Contact unavailable',
      beds: {
        icu: { available: 2, total: 16 },
        hdu: { available: 3, total: 10 },
        general: { available: 14, total: 80 },
      },
      avgOpdWaitMins: 46,
      status: 'DIVERSION',
    },
  ],
}

// Mock preview matching POST /api/core/public/tokens/lookup response contract
export const mockTokens = [
  {
    tokenCode: 'OPD-104',
    hospitalName: 'City General Hospital',
    department: 'General Medicine',
    priorityLevel: 'ROUTINE',
    status: 'WAITING',
    patientsAhead: 4,
    estimatedWaitMins: 25,
    predictionSource: 'MMC_MODEL',
    lastUpdated: '2026-12-18T18:02:00Z',
  },
  {
    tokenCode: 'OPD-209',
    hospitalName: 'Northside Trauma & Care Center',
    department: 'Orthopedics',
    priorityLevel: 'URGENT',
    status: 'WAITING',
    patientsAhead: 1,
    estimatedWaitMins: 10,
    predictionSource: 'MMC_MODEL',
    lastUpdated: '2026-12-18T18:02:30Z',
  },
  {
    tokenCode: 'OPD-315',
    hospitalName: 'Westridge Civil Hospital',
    department: 'Pediatrics',
    priorityLevel: 'ROUTINE',
    status: 'IN_CONSULTATION',
    patientsAhead: 0,
    estimatedWaitMins: 0,
    predictionSource: 'QUEUE_LIVE',
    lastUpdated: '2026-12-18T18:03:00Z',
  },
  {
    tokenCode: 'OPD-422',
    hospitalName: 'South Park Specialty Hospital',
    department: 'Cardiology',
    priorityLevel: 'PRIORITY',
    status: 'WAITING',
    patientsAhead: 2,
    estimatedWaitMins: 18,
    predictionSource: 'ML_ENSEMBLE',
    lastUpdated: '2026-12-18T18:03:15Z',
  },
]
