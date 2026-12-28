import { computeCityBedTotals } from '../utils/bedFeed.js'
import {
  calculateOccupancyPct,
  getOccupancyTier,
} from '../utils/bedStatus.js'

const BED_CATEGORIES = [
  { key: 'icu', label: 'ICU Beds', description: 'Intensive Care Unit' },
  { key: 'hdu', label: 'HDU Beds', description: 'High Dependency Unit' },
  { key: 'general', label: 'General Beds', description: 'General Ward' },
]

const TIER_STYLES = {
  NO_DATA: {
    label: 'No Data',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
    barClass: 'bg-secondary',
  },
  DIVERSION: {
    label: 'Critical',
    badgeClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
    barClass: 'bg-danger',
  },
  HIGH_LOAD: {
    label: 'High Load',
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
    barClass: 'bg-warning',
  },
  NORMAL: {
    label: 'Normal',
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
    barClass: 'bg-success',
  },
}

function SummaryBar({ hospitals = [], isStale = false }) {
  const totals = computeCityBedTotals(hospitals)
  const { liveHospitalCount, pausedHospitalCount } = totals

  return (
    <section className="mb-4" aria-labelledby="summary-heading">
      <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-3">
        <div className="d-flex align-items-center gap-2">
          <h2 id="summary-heading" className="h5 fw-bold mb-0">
            All simulated cities — Bed Summary
          </h2>
          {isStale && (
            <span className="badge rounded-pill border bg-warning-subtle text-warning-emphasis border-warning-subtle">
              Stale snapshot
            </span>
          )}
        </div>
        <span className="text-secondary small">
          {pausedHospitalCount > 0
            ? `${liveHospitalCount} of ${hospitals.length} hospitals reporting live (${pausedHospitalCount} paused)`
            : `Aggregated across ${liveHospitalCount} ${
                liveHospitalCount === 1 ? 'hospital' : 'hospitals'
              }`}
        </span>
      </div>

      <div className="row g-3">
        {BED_CATEGORIES.map(({ key, label, description }) => {
          const { available, total } = totals[key]
          const occupancyPct = calculateOccupancyPct(available, total)
          const tier = getOccupancyTier(occupancyPct, total)
          const status = TIER_STYLES[tier]

          return (
            <div key={key} className="col-12 col-md-4">
              <article
                className={`card shadow-sm h-100 ${
                  isStale ? 'border border-warning-subtle' : 'border-0'
                }`}
              >
                <div className="card-body d-flex flex-column">
                  <div className="d-flex align-items-start justify-content-between gap-2 mb-2">
                    <div>
                      <h3 className="h6 fw-semibold mb-0">{label}</h3>
                      <p className="text-secondary small mb-0">{description}</p>
                    </div>
                    <span
                      className={`badge rounded-pill border ${status.badgeClass}`}
                    >
                      {status.label}
                    </span>
                  </div>

                  <p className="fs-4 fw-bold text-dark mb-1">
                    {available} / {total}{' '}
                    <span className="fs-6 fw-normal text-secondary">
                      available
                    </span>
                  </p>

                  <div className="mt-auto pt-2">
                    <div className="d-flex justify-content-between small text-secondary mb-1">
                      <span>Occupancy</span>
                      <span className="fw-semibold text-dark">
                        {occupancyPct}%
                      </span>
                    </div>

                    <div className="progress" style={{ height: '0.5rem' }}>
                      <div
                        className={`progress-bar ${status.barClass}`}
                        role="progressbar"
                        style={{ width: `${occupancyPct}%` }}
                        aria-valuenow={occupancyPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${label} occupancy: ${occupancyPct}% (${available} of ${total} beds available)`}
                      />
                    </div>
                  </div>
                </div>
              </article>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default SummaryBar
