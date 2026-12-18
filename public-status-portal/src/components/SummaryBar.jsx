const BED_CATEGORIES = [
  { key: 'icu', label: 'ICU Beds', description: 'Intensive Care Unit' },
  { key: 'hdu', label: 'HDU Beds', description: 'High Dependency Unit' },
  { key: 'general', label: 'General Beds', description: 'General Ward' },
]

function getCategoryTotals(hospitals, bedKey) {
  return hospitals.reduce(
    (totals, hospital) => {
      const category = hospital?.beds?.[bedKey]
      const available = Number(category?.available ?? 0)
      const total = Number(category?.total ?? 0)

      return {
        available: totals.available + available,
        total: totals.total + total,
      }
    },
    { available: 0, total: 0 }
  )
}

function getOccupancyStatus(occupancyPct, total) {
  if (total === 0) {
    return {
      label: 'No Data',
      badgeClass: 'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
      barClass: 'bg-secondary',
    }
  }

  if (occupancyPct > 85) {
    return {
      label: 'Critical',
      badgeClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
      barClass: 'bg-danger',
    }
  }

  if (occupancyPct >= 75) {
    return {
      label: 'High Load',
      badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
      barClass: 'bg-warning',
    }
  }

  return {
    label: 'Normal',
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
    barClass: 'bg-success',
  }
}

function SummaryBar({ hospitals = [] }) {
  return (
    <section className="mb-4" aria-labelledby="summary-heading">
      <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-3">
        <h2 id="summary-heading" className="h5 fw-bold mb-0">
          City-Wide Bed Summary
        </h2>
        <span className="text-secondary small">
          Aggregated across {hospitals.length}{' '}
          {hospitals.length === 1 ? 'hospital' : 'hospitals'}
        </span>
      </div>

      <div className="row g-3">
        {BED_CATEGORIES.map(({ key, label, description }) => {
          const { available, total } = getCategoryTotals(hospitals, key)
          const occupied = Math.max(0, total - available)
          const rawOccupancyPct =
            total === 0 ? 0 : Math.round((occupied / total) * 100)
          const occupancyPct = Math.min(100, Math.max(0, rawOccupancyPct))
          const status = getOccupancyStatus(occupancyPct, total)

          return (
            <div key={key} className="col-12 col-md-4">
              <article className="card border-0 shadow-sm h-100">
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
