import { useState } from 'react'
import HospitalCard from './HospitalCard.jsx'
import { isHospitalPaused } from '../utils/bedFeed.js'

const DEFAULT_SORT = 'distance'

function HospitalList({
  hospitals = [],
  serverUpdatedAt = null,
  isStale = false,
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [icuOnly, setIcuOnly] = useState(false)
  const [sortBy, setSortBy] = useState(DEFAULT_SORT)

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const hasActiveFilters =
    searchQuery !== '' || icuOnly || sortBy !== DEFAULT_SORT

  const filteredHospitals = hospitals.filter((hospital) => {
    const matchesQuery =
      normalizedQuery === '' ||
      hospital.name.toLowerCase().includes(normalizedQuery) ||
      hospital.area.toLowerCase().includes(normalizedQuery)

    const isPaused = isHospitalPaused(hospital)
    const rawIcuAvailable = hospital?.beds?.icu?.available
    const hasConfirmedIcu =
      !isPaused && rawIcuAvailable != null && Number(rawIcuAvailable) > 0
    const matchesIcu = !icuOnly || hasConfirmedIcu

    return matchesQuery && matchesIcu
  })

  // Sort a shallow copy so we never mutate the hospitals prop or filtered source.
  const sortedHospitals = [...filteredHospitals].sort((a, b) => {
    if (sortBy === 'wait') {
      return a.avgOpdWaitMins - b.avgOpdWaitMins || a.distanceKm - b.distanceKm
    }

    if (sortBy === 'icu') {
      const pausedA = isHospitalPaused(a) || a?.beds?.icu?.available == null
      const pausedB = isHospitalPaused(b) || b?.beds?.icu?.available == null
      if (pausedA !== pausedB) {
        return pausedA ? 1 : -1
      }
      if (pausedA && pausedB) {
        return a.distanceKm - b.distanceKm
      }
      const icuA = Number(a.beds.icu.available)
      const icuB = Number(b.beds.icu.available)
      return icuB - icuA || a.distanceKm - b.distanceKm
    }

    return a.distanceKm - b.distanceKm
  })

  function handleResetFilters() {
    setSearchQuery('')
    setIcuOnly(false)
    setSortBy(DEFAULT_SORT)
  }

  return (
    <section aria-labelledby="hospitals-heading">
      <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-3">
        <h2 id="hospitals-heading" className="h5 fw-bold mb-0">
          Hospitals
        </h2>
        <p
          className="text-secondary small mb-0"
          role="status"
          aria-live="polite"
        >
          Showing <strong className="text-dark">{sortedHospitals.length}</strong>{' '}
          of <strong className="text-dark">{hospitals.length}</strong>{' '}
          {hospitals.length === 1 ? 'hospital' : 'hospitals'}
        </p>
      </div>

      <div className="card border-0 shadow-sm p-3 mb-4">
        <div className="row g-3 align-items-end">
          <div className="col-12 col-md-5">
            <label
              htmlFor="hospital-search"
              className="form-label small fw-semibold text-dark mb-1"
            >
              Search by hospital or area
            </label>
            <input
              id="hospital-search"
              type="search"
              className="form-control"
              placeholder="e.g., City General or North District"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>

          <div className="col-12 col-sm-6 col-md-3">
            <label
              htmlFor="hospital-sort"
              className="form-label small fw-semibold text-dark mb-1"
            >
              Sort by
            </label>
            <select
              id="hospital-sort"
              className="form-select"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value)}
            >
              <option value="distance">Nearest Distance</option>
              <option value="wait">Shortest OPD Wait</option>
              <option value="icu">Most ICU Beds</option>
            </select>
          </div>

          <div className="col-12 col-sm-6 col-md-4 d-flex flex-wrap align-items-center justify-content-between gap-2 pb-1">
            <div className="form-check form-switch mb-0">
              <input
                id="icu-only-toggle"
                className="form-check-input"
                type="checkbox"
                role="switch"
                checked={icuOnly}
                onChange={(event) => setIcuOnly(event.target.checked)}
              />
              <label
                htmlFor="icu-only-toggle"
                className="form-check-label small fw-semibold text-dark"
              >
                ICU Available Only
              </label>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>
      </div>

      {sortedHospitals.length === 0 ? (
        <div
          className="card border-0 shadow-sm p-4 text-center"
          role="status"
          aria-live="polite"
        >
          <p className="fw-semibold text-dark mb-1">No hospitals found</p>
          <p className="text-secondary small mb-3">
            No hospitals match your current search or ICU availability filter.
          </p>
          {hasActiveFilters && (
            <div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="row g-3">
          {sortedHospitals.map((hospital) => (
            <div key={hospital.id} className="col-12 col-md-6 col-lg-4">
              <HospitalCard
                hospital={hospital}
                serverUpdatedAt={serverUpdatedAt}
                isStale={isStale}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export default HospitalList
