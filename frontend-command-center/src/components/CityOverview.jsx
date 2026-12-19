const LOAD_STATUS_META = {
  NORMAL: {
    label: 'Normal',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    dotClass: 'bg-success',
  },
  HIGH_LOAD: {
    label: 'High Load',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
  },
  DIVERSION: {
    label: 'Diversion',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    dotClass: 'bg-danger',
  },
}

function formatTimestamp(isoString) {
  if (!isoString) {
    return null
  }
  return new Date(isoString).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function CityOverview({ hospitals, updatedAt, isRefreshing, onRefresh }) {
  const totals = hospitals.reduce(
    (acc, hospital) => ({
      icuAvailable: acc.icuAvailable + hospital.beds.icu.available,
      icuTotal: acc.icuTotal + hospital.beds.icu.total,
      hduAvailable: acc.hduAvailable + hospital.beds.hdu.available,
      hduTotal: acc.hduTotal + hospital.beds.hdu.total,
      generalAvailable: acc.generalAvailable + hospital.beds.general.available,
      generalTotal: acc.generalTotal + hospital.beds.general.total,
    }),
    {
      icuAvailable: 0,
      icuTotal: 0,
      hduAvailable: 0,
      hduTotal: 0,
      generalAvailable: 0,
      generalTotal: 0,
    }
  )

  return (
    <div aria-busy={isRefreshing}>
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-3 mb-4">
        <div>
          <h1 className="h3 fw-bold text-dark mb-1">
            Citywide Hospital Capacity Overview
          </h1>
          <p className="text-secondary small mb-0">
            Live aggregate availability across all active network hospitals.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-3">
          {updatedAt && (
            <span className="text-secondary small" aria-live="polite">
              Updated:{' '}
              <strong className="text-dark">
                {formatTimestamp(updatedAt)}
              </strong>
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm btn-primary fw-semibold"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="alert alert-info border-0 shadow-sm mb-4" role="status">
        <strong className="d-block">Read-Only City Authority Scope</strong>
        <span className="small">
          Your <code>CITY_AUTHORITY</code> role provides citywide visibility
          across participating hospitals without permission to hold or admit
          individual hospital beds.
        </span>
      </div>

      {/* Citywide Totals */}
      <section aria-label="Citywide bed totals" className="row g-3 mb-4">
        <div className="col-12 col-sm-4">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">ICU Beds</div>
              <div className="h3 fw-bold text-dark mb-0">
                {totals.icuAvailable}{' '}
                <span className="fs-6 fw-normal text-secondary">
                  / {totals.icuTotal} available
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="col-12 col-sm-4">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">HDU Beds</div>
              <div className="h3 fw-bold text-dark mb-0">
                {totals.hduAvailable}{' '}
                <span className="fs-6 fw-normal text-secondary">
                  / {totals.hduTotal} available
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="col-12 col-sm-4">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">General Beds</div>
              <div className="h3 fw-bold text-dark mb-0">
                {totals.generalAvailable}{' '}
                <span className="fs-6 fw-normal text-secondary">
                  / {totals.generalTotal} available
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {hospitals.length === 0 ? (
        <div className="card border-0 shadow-sm">
          <div className="card-body py-5 text-center">
            <h2 className="h6 fw-semibold text-dark mb-1">
              No active hospitals found
            </h2>
            <p className="text-secondary small mb-0">
              Active network hospitals will appear here once registered.
            </p>
          </div>
        </div>
      ) : (
        <div className="row g-3">
          {hospitals.map((hospital) => {
            const statusMeta =
              LOAD_STATUS_META[hospital.status] || LOAD_STATUS_META.NORMAL

            return (
              <div key={hospital.id} className="col-12 col-md-6 col-xl-4">
                <article className="card border-0 shadow-sm h-100">
                  <div className="card-body d-flex flex-column gap-3">
                    <div className="d-flex align-items-start justify-content-between gap-2">
                      <div>
                        <h2 className="h6 fw-bold text-dark mb-1">
                          {hospital.name}
                        </h2>
                        <p className="text-secondary small mb-0">
                          {hospital.area} · {hospital.distanceKm} km ·{' '}
                          <code>{hospital.id}</code>
                        </p>
                      </div>
                      <span
                        className={`badge rounded-pill d-inline-flex align-items-center gap-2 px-2 py-1 flex-shrink-0 ${statusMeta.badgeClass}`}
                      >
                        <span
                          className={`status-dot ${statusMeta.dotClass}`}
                          aria-hidden="true"
                        />
                        <span>{statusMeta.label}</span>
                      </span>
                    </div>

                    <div className="row g-2 text-center mt-auto">
                      <div className="col-4">
                        <div className="p-2 rounded bg-light border">
                          <div className="small text-secondary">ICU</div>
                          <div className="fw-bold text-dark">
                            {hospital.beds.icu.available}/
                            {hospital.beds.icu.total}
                          </div>
                        </div>
                      </div>
                      <div className="col-4">
                        <div className="p-2 rounded bg-light border">
                          <div className="small text-secondary">HDU</div>
                          <div className="fw-bold text-dark">
                            {hospital.beds.hdu.available}/
                            {hospital.beds.hdu.total}
                          </div>
                        </div>
                      </div>
                      <div className="col-4">
                        <div className="p-2 rounded bg-light border">
                          <div className="small text-secondary">General</div>
                          <div className="fw-bold text-dark">
                            {hospital.beds.general.available}/
                            {hospital.beds.general.total}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="d-flex justify-content-between small text-secondary pt-1 border-top">
                      <span>Avg OPD wait: {hospital.avgOpdWaitMins} mins</span>
                      <span>{hospital.emergencyPhone}</span>
                    </div>
                  </div>
                </article>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default CityOverview
