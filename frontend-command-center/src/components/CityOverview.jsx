import {
  canFetchCityAvailability,
  computeCityBedTotals,
  formatFeedTimestamp,
  getHospitalStatusMeta,
  isHospitalPaused,
} from '../utils/cityHospitalFeed.js'

function CityOverview({
  cities = [],
  citiesLoading = false,
  citiesError = null,
  selectedCity = '',
  hospitals = [],
  status = 'idle', // 'idle' | 'loading' | 'loaded' | 'error'
  error = null,
  ambiguousCandidates = [],
  lastFetchedAt = null,
  updatedAt = null,
  onSelectCity,
  onRefresh,
}) {
  const hasSelectedCity = canFetchCityAvailability(selectedCity)
  const isLoading = status === 'loading'
  const isRefreshing = isLoading && hospitals.length > 0
  const totals = computeCityBedTotals(hospitals)
  const formattedLastChecked = formatFeedTimestamp(lastFetchedAt)
  const formattedUpdated = formatFeedTimestamp(updatedAt)

  return (
    <div aria-busy={isLoading}>
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-3 mb-4">
        <div>
          <h1 className="h3 fw-bold text-dark mb-1">
            City Authority Capacity Overview
          </h1>
          <p className="text-secondary small mb-0">
            Select a city to view read-only hospital availability. CareGrid
            never combines multiple cities into one total.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <div className="d-flex align-items-center gap-2">
            <label
              htmlFor="city-authority-city-select"
              className="small fw-semibold text-dark mb-0"
            >
              City
            </label>
            <select
              id="city-authority-city-select"
              className="form-select form-select-sm"
              value={selectedCity}
              onChange={(event) => onSelectCity(event.target.value)}
              disabled={citiesLoading}
            >
              <option value="">
                {citiesLoading ? 'Loading cities...' : 'Select a city'}
              </option>
              {cities.map((cityName) => (
                <option key={cityName} value={cityName}>
                  {cityName}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-primary fw-semibold"
            onClick={onRefresh}
            disabled={!hasSelectedCity || isLoading}
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {citiesError && (
        <div className="alert alert-danger py-2 px-3 small mb-4" role="alert">
          {citiesError}
        </div>
      )}

      <div className="alert alert-info border-0 shadow-sm mb-4" role="status">
        <strong className="d-block">Read-Only City Health Authority Scope</strong>
        <span className="small">
          Your City Health Authority account provides read-only oversight across
          participating hospitals without permission to reserve or admit beds.
          {hasSelectedCity && status === 'loaded' && (
            <span className="ms-1">
              Showing results requested for{' '}
              <strong>{selectedCity}</strong>.
            </span>
          )}
        </span>
      </div>

      {(formattedLastChecked || formattedUpdated || status === 'loaded') && hasSelectedCity && (
        <div
          className="d-flex flex-wrap gap-3 small text-secondary mb-3"
          aria-live="polite"
        >
          {formattedLastChecked && (
            <span>
              Last checked:{' '}
              <strong className="text-dark">{formattedLastChecked}</strong>
            </span>
          )}
          <span>
            Hospital data updated:{' '}
            <strong className="text-dark">
              {formattedUpdated || 'No recent hospital updates'}
            </strong>
          </span>
        </div>
      )}

      {status === 'error' && error && (
        <div
          className={`alert ${
            ambiguousCandidates.length > 0 ? 'alert-warning' : 'alert-danger'
          } d-flex flex-column gap-2 mb-4`}
          role="alert"
        >
          <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2">
            <div>
              <strong className="d-block">
                {ambiguousCandidates.length > 0
                  ? `Multiple cities match "${selectedCity}"`
                  : `Unable to load availability for ${selectedCity}`}
              </strong>
              <span className="small">{error}</span>
            </div>
            {ambiguousCandidates.length === 0 && (
              <button
                type="button"
                className="btn btn-sm btn-danger fw-semibold flex-shrink-0"
                onClick={onRefresh}
                disabled={!hasSelectedCity}
              >
                Retry
              </button>
            )}
          </div>
          {ambiguousCandidates.length > 0 && (
            <div className="d-flex flex-wrap gap-2">
              {ambiguousCandidates.map((candidate) => (
                <button
                  key={candidate.cityId}
                  type="button"
                  className="btn btn-sm btn-warning fw-semibold"
                  onClick={() => onSelectCity(candidate.name)}
                >
                  {candidate.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!hasSelectedCity || status === 'idle' ? (
        <div className="card border-0 shadow-sm p-5 text-center">
          <h2 className="h6 fw-semibold text-dark mb-1">
            Select a city to view hospital capacity
          </h2>
          <p className="text-secondary small mb-0">
            No unfiltered citywide request is made automatically. Pick a city
            above to load its live hospital counts.
          </p>
        </div>
      ) : isLoading && hospitals.length === 0 ? (
        <section
          className="card border-0 shadow-sm p-5 text-center"
          role="status"
          aria-live="polite"
        >
          <div
            className="spinner-border text-primary mb-2 mx-auto"
            aria-hidden="true"
          />
          <h2 className="h6 fw-semibold text-dark mb-1">
            Loading hospitals for {selectedCity}…
          </h2>
          <p className="text-secondary small mb-0">
            Fetching anonymous bed availability for {selectedCity}.
          </p>
        </section>
      ) : status === 'error' && hospitals.length === 0 ? null : totals.isEmpty ? (
        <div className="card border-0 shadow-sm p-5 text-center" role="status">
          <h2 className="h6 fw-semibold text-dark mb-1">
            No active hospitals found in {selectedCity}
          </h2>
          <p className="text-secondary small mb-0">
            Active network hospitals registered in {selectedCity} will appear
            here. CareGrid never substitutes another city automatically.
          </p>
        </div>
      ) : (
        <>
          {totals.allPaused ? (
            <div
              className="alert alert-warning border shadow-sm mb-4"
              role="status"
            >
              <strong className="d-block">No hospitals reporting</strong>
              <span className="small">
                All {totals.pausedCount} registered{' '}
                {totals.pausedCount === 1 ? 'hospital' : 'hospitals'} in{' '}
                <strong>{selectedCity}</strong>{' '}
                {totals.pausedCount === 1 ? 'is' : 'are'} currently paused.
                Numeric bed totals are hidden until live reporting resumes.
              </span>
            </div>
          ) : (
            <section
              aria-label={`Bed totals for ${selectedCity}`}
              className="mb-4"
            >
              <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
                <h2 className="h6 fw-bold text-dark mb-0">
                  {selectedCity} Bed Totals
                </h2>
                <span className="small text-secondary">
                  {totals.pausedCount > 0
                    ? `${totals.liveCount} reporting live · ${totals.pausedCount} paused (excluded from totals)`
                    : `${totals.liveCount} ${
                        totals.liveCount === 1 ? 'hospital' : 'hospitals'
                      } reporting live`}
                </span>
              </div>

              <div className="row g-2 g-md-3">
                {[
                  { key: 'icu', label: 'ICU Beds' },
                  { key: 'hdu', label: 'HDU Beds' },
                  { key: 'general', label: 'General Beds' },
                ].map(({ key, label }) => (
                  <div key={key} className="col-6 col-sm-4">
                    <div className="card border-0 shadow-sm h-100">
                      <div className="card-body py-2 px-3 py-md-3">
                        <div className="text-secondary small fw-medium">
                          {label}
                        </div>
                        <div className="h4 fw-bold text-dark mb-0">
                          {totals[key].available}{' '}
                          <span className="fs-6 fw-normal text-secondary">
                            / {totals[key].total} available
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="row g-3">
            {hospitals.map((hospital) => {
              const paused = isHospitalPaused(hospital)
              const statusMeta = getHospitalStatusMeta(hospital)

              return (
                <div key={hospital.id} className="col-12 col-md-6 col-xl-4">
                  <article
                    className={`card shadow-sm h-100 ${
                      paused ? 'border border-warning-subtle' : 'border-0'
                    }`}
                  >
                    <div className="card-body d-flex flex-column gap-3">
                      <div className="d-flex align-items-start justify-content-between gap-2">
                        <div className="caregrid-flex-text">
                          <h3 className="h6 fw-bold text-dark mb-1 caregrid-hospital-name">
                            {hospital.name}
                          </h3>
                          <p className="text-secondary small mb-0">
                            {hospital.area} · {selectedCity} ·{' '}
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

                      {paused && (
                        <div
                          className="alert alert-warning py-2 px-3 small mb-0"
                          role="status"
                        >
                          {hospital.publicNotice ||
                            'Availability temporarily paused — bed counts hidden.'}
                        </div>
                      )}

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
                        <span>Contact unavailable</span>
                      </div>
                    </div>
                  </article>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

export default CityOverview
