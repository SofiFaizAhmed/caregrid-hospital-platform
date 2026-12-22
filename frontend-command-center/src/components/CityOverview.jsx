import { useMemo, useState } from 'react'
import {
  groupAndSummarizeByCity,
  isHospitalPaused,
} from '../utils/cityHospitalFeed.js'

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
  PAUSED: {
    label: 'Availability Paused',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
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
  const cityGroups = useMemo(
    () => groupAndSummarizeByCity(hospitals),
    [hospitals]
  )
  const [selectedCity, setSelectedCity] = useState('')

  const activeGroup = useMemo(() => {
    if (cityGroups.length === 0) {
      return null
    }
    const match = cityGroups.find(
      (g) => g.city.toLowerCase() === selectedCity.toLowerCase()
    )
    return match || cityGroups[0]
  }, [cityGroups, selectedCity])

  const totals = activeGroup?.totals || {
    liveCount: 0,
    pausedCount: 0,
    icu: { available: 0, total: 0 },
    hdu: { available: 0, total: 0 },
    general: { available: 0, total: 0 },
  }
  const activeHospitals = activeGroup?.hospitals || []
  const missingCityField =
    activeGroup?.city === 'Unspecified' &&
    activeHospitals.some((h) => !h.city)

  return (
    <div aria-busy={isRefreshing}>
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-3 mb-4">
        <div>
          <h1 className="h3 fw-bold text-dark mb-1">
            Citywide Hospital Capacity Overview
          </h1>
          <p className="text-secondary small mb-0">
            Live aggregate availability scoped by city. Paused hospitals are
            excluded from bed totals.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-3">
          {cityGroups.length > 1 && (
            <div className="d-flex align-items-center gap-2">
              <label
                htmlFor="overview-city-select"
                className="small fw-semibold text-dark mb-0"
              >
                City
              </label>
              <select
                id="overview-city-select"
                className="form-select form-select-sm"
                value={activeGroup?.city || ''}
                onChange={(event) => setSelectedCity(event.target.value)}
              >
                {cityGroups.map((group) => (
                  <option key={group.city} value={group.city}>
                    {group.city}
                  </option>
                ))}
              </select>
            </div>
          )}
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
          {totals.pausedCount > 0 && (
            <span className="ms-1 fw-semibold">
              ({totals.pausedCount}{' '}
              {totals.pausedCount === 1 ? 'hospital is' : 'hospitals are'}{' '}
              paused and excluded from bed totals.)
            </span>
          )}
        </span>
      </div>

      {missingCityField && (
        <div className="alert alert-light border small mb-4" role="status">
          <strong>Note:</strong> The backend overview payload currently omits
          per-hospital <code>city</code> labels, so all rows are grouped under{' '}
          <code>Unspecified</code> rather than guessing city names.
        </div>
      )}

      {/* City-scoped, pause-safe Totals */}
      <section
        aria-label={`Bed totals for ${activeGroup?.city || 'selected city'}`}
        className="row g-3 mb-4"
      >
        {[
          { key: 'icu', label: 'ICU Beds' },
          { key: 'hdu', label: 'HDU Beds' },
          { key: 'general', label: 'General Beds' },
        ].map(({ key, label }) => (
          <div key={key} className="col-12 col-sm-4">
            <div className="card border-0 shadow-sm h-100">
              <div className="card-body py-3">
                <div className="text-secondary small fw-medium">{label}</div>
                <div className="h3 fw-bold text-dark mb-0">
                  {totals[key].available}{' '}
                  <span className="fs-6 fw-normal text-secondary">
                    / {totals[key].total} available
                  </span>
                </div>
              </div>
            </div>
          </div>
        ))}
      </section>

      {activeHospitals.length === 0 ? (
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
          {activeHospitals.map((hospital) => {
            const paused = isHospitalPaused(hospital)
            const statusMeta = paused
              ? LOAD_STATUS_META.PAUSED
              : LOAD_STATUS_META[hospital.status] || LOAD_STATUS_META.NORMAL

            return (
              <div key={hospital.id} className="col-12 col-md-6 col-xl-4">
                <article
                  className={`card shadow-sm h-100 ${
                    paused ? 'border border-warning-subtle' : 'border-0'
                  }`}
                >
                  <div className="card-body d-flex flex-column gap-3">
                    <div className="d-flex align-items-start justify-content-between gap-2">
                      <div>
                        <h2 className="h6 fw-bold text-dark mb-1">
                          {hospital.name}
                        </h2>
                        <p className="text-secondary small mb-0">
                          {hospital.area} · <code>{hospital.id}</code>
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

                    {paused ? (
                      <div
                        className="alert alert-warning py-2 px-3 small mb-0"
                        role="status"
                      >
                        {hospital.publicNotice ||
                          'Availability temporarily paused — bed counts hidden.'}
                      </div>
                    ) : null}

                    <div className="row g-2 text-center mt-auto">
                      {['icu', 'hdu', 'general'].map((bedKey) => (
                        <div key={bedKey} className="col-4">
                          <div className="p-2 rounded bg-light border">
                            <div className="small text-secondary text-uppercase">
                              {bedKey}
                            </div>
                            <div className="fw-bold text-dark">
                              {paused
                                ? '—'
                                : `${hospital.beds?.[bedKey]?.available ?? '—'}/${
                                    hospital.beds?.[bedKey]?.total ?? '—'
                                  }`}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="d-flex justify-content-between small text-secondary pt-1 border-top">
                      <span>
                        {paused
                          ? 'Feed paused'
                          : `Avg OPD wait: ${hospital.avgOpdWaitMins} mins`}
                      </span>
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
