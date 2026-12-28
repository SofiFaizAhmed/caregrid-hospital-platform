import { useRef, useState } from 'react'
import {
  buildDirectoryCityGroups,
  directory,
  directoryCity,
  formatDirectoryCountLabel,
  getAmbiguousDirectoryChoices,
  getBackendCityName,
  resolveCanonicalCityId,
} from '../utils/hospitalDirectory.js'
import { focusControlVisibly } from '../utils/opdTrackerToggle.js'

export default function HospitalDirectory({
  savedCity,
  selectedCity: controlledCity,
  onCityChange = null,
  searchQuery: controlledQuery,
  onSearchQueryChange = null,
  onClearFilters = null,
  onClearSearch = null,
  onFocusCity = null,
  onFocusSearch = null,
  isSimulationOpen = false,
  onExploreSimulation = null,
  hideSearchControls = false,
}) {
  const isCityControlled = controlledCity !== undefined
  const isQueryControlled = controlledQuery !== undefined
  const [internalCity, setInternalCity] = useState(() =>
    getBackendCityName(directoryCity(savedCity) || savedCity)
  )
  const [internalQuery, setInternalQuery] = useState('')
  const citySelectRef = useRef(null)
  const queryInputRef = useRef(null)

  const effectiveCity = isCityControlled ? controlledCity : internalCity
  const query = isQueryControlled ? controlledQuery : internalQuery
  const trimmedQuery = String(query ?? '').trim()
  const selectedCityId = resolveCanonicalCityId(effectiveCity)
  const ambiguousChoices = getAmbiguousDirectoryChoices(effectiveCity)
  const isAmbiguous = ambiguousChoices.length > 0
  const selectValue = selectedCityId || (effectiveCity ? effectiveCity : '')
  const groups = buildDirectoryCityGroups(effectiveCity, query)
  const count = groups.reduce((sum, group) => sum + group.hospitals.length, 0)
  const countLabel = formatDirectoryCountLabel({
    count,
    cityCount: groups.length,
    isAmbiguous,
  })
  const showEmptySearchState =
    !isAmbiguous && !count && (Boolean(selectedCityId) || Boolean(trimmedQuery))

  function applyCityChoice(rawCity) {
    const nextValue = getBackendCityName(rawCity)
    if (isCityControlled && typeof onCityChange === 'function') {
      onCityChange(nextValue, { clearSearch: false })
    } else {
      setInternalCity(nextValue)
      setInternalQuery('')
    }
  }

  function handleCitySelect(event) {
    applyCityChoice(event.target.value)
  }

  function handleChooseAmbiguousCity(choice) {
    applyCityChoice(choice.backendName)
    if (typeof onFocusCity === 'function') {
      onFocusCity()
    } else {
      focusControlVisibly(citySelectRef.current)
    }
  }

  function handleQueryChange(event) {
    const nextValue = event.target.value
    if (isQueryControlled && typeof onSearchQueryChange === 'function') {
      onSearchQueryChange(nextValue)
    } else {
      setInternalQuery(nextValue)
    }
  }

  function handleClearSearchOnly() {
    if (typeof onClearSearch === 'function') {
      onClearSearch()
      return
    }
    if (isQueryControlled && typeof onSearchQueryChange === 'function') {
      onSearchQueryChange('')
    } else {
      setInternalQuery('')
    }
    if (typeof onFocusSearch === 'function') {
      onFocusSearch()
    } else {
      focusControlVisibly(queryInputRef.current)
    }
  }

  function handleClear() {
    if (typeof onClearFilters === 'function') {
      onClearFilters()
    } else {
      if (isCityControlled && typeof onCityChange === 'function') {
        onCityChange('', { clearSearch: true })
      } else {
        setInternalCity('')
      }
      if (isQueryControlled && typeof onSearchQueryChange === 'function') {
        onSearchQueryChange('')
      } else {
        setInternalQuery('')
      }
    }
    if (typeof onFocusSearch === 'function') {
      onFocusSearch()
    } else {
      focusControlVisibly(queryInputRef.current)
    }
  }

  return (
    <section aria-label="Hospital directory" className="hospital-directory">
      {!hideSearchControls && (
        <div className="directory-tools mb-2">
          <div className="row g-3">
            <div className="col-md-5">
              <label className="form-label fw-semibold" htmlFor="city-selector">City</label>
              <select
                ref={citySelectRef}
                id="city-selector"
                className="form-select"
                value={selectValue}
                onChange={handleCitySelect}
              >
                <option value="">All cities</option>
                {!selectedCityId && effectiveCity && (
                  <option value={effectiveCity} disabled>
                    {isAmbiguous
                      ? `${effectiveCity} (choose a state)`
                      : `${effectiveCity} (no directory listings)`}
                  </option>
                )}
                {directory.map((group) => (
                  <option key={group.cityId} value={group.cityId}>
                    {group.city}, {group.state}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-md-7">
              <label className="form-label fw-semibold" htmlFor="directory-query">Search hospitals</label>
              <input
                ref={queryInputRef}
                id="directory-query"
                type="search"
                value={query}
                className="form-control"
                placeholder="Hospital name or neighbourhood"
                onChange={handleQueryChange}
              />
            </div>
          </div>
          <div className="d-flex flex-wrap gap-2 align-items-center justify-content-between mt-3">
            <span className="fw-semibold" role="status">
              {countLabel}
            </span>
            {(query || effectiveCity) && (
              <button
                type="button"
                className="btn btn-link caregrid-teal-link p-0 caregrid-action-btn"
                onClick={handleClear}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}

      <p className="directory-note small" role="note">
        <strong className="caregrid-navy">Public directory listing · Live availability unknown.</strong>{' '}
        Confirm services and availability directly with the hospital.
      </p>

      {isAmbiguous && (
        <div className="alert alert-warning mt-3 mb-0 small" role="status">
          <strong className="d-block mb-1">
            Multiple cities match &ldquo;{effectiveCity}&rdquo;
          </strong>
          <p className="mb-2">
            Choose your state so CareGrid shows the right directory listings:
          </p>
          <div className="d-flex flex-wrap gap-2" role="group" aria-label="Choose city state">
            {ambiguousChoices.map((choice) => (
              <button
                key={choice.cityId}
                type="button"
                className="btn btn-sm btn-warning fw-semibold caregrid-action-btn"
                onClick={() => handleChooseAmbiguousCity(choice)}
              >
                {choice.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary fw-semibold caregrid-action-btn"
              onClick={handleClear}
            >
              Show all cities
            </button>
          </div>
        </div>
      )}

      {!isAmbiguous && savedCity && !directoryCity(savedCity) && !effectiveCity && (
        <p className="mt-2 mb-0 small text-secondary">
          Choose a city to narrow the list. Your saved city has no exact match.
        </p>
      )}

      {!isAmbiguous && !selectedCityId && effectiveCity && (
        <div className="alert alert-info mt-3 mb-0 small d-flex flex-wrap align-items-center justify-content-between gap-2" role="status">
          <span>
            0 hospital directory listings for <strong>{effectiveCity}</strong> yet.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary fw-semibold caregrid-action-btn"
            onClick={handleClear}
          >
            Show all cities
          </button>
        </div>
      )}

      {showEmptySearchState && (
        <div className="directory-empty mt-3" role="status">
          <p className="fw-semibold caregrid-navy mb-1">
            {trimmedQuery
              ? `0 hospital directory listings for “${trimmedQuery}”`
              : '0 hospital directory listings'}
          </p>
          <p className="small text-secondary mb-3">
            No real directory listings matched this search.
            {!isSimulationOpen && typeof onExploreSimulation === 'function'
              ? ' Looking for a fictional demo hospital? Explore simulated availability below without losing your search.'
              : ''}
          </p>
          <div className="d-flex flex-wrap gap-2">
            {!isSimulationOpen && typeof onExploreSimulation === 'function' && (
              <button
                type="button"
                className="btn btn-sm caregrid-sim-toggle-btn fw-semibold"
                onClick={onExploreSimulation}
              >
                Explore simulated availability
              </button>
            )}
            {trimmedQuery ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary fw-semibold caregrid-action-btn"
                onClick={handleClearSearchOnly}
              >
                Clear search
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary fw-semibold caregrid-action-btn"
                onClick={handleClear}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}

      {groups.map((group) => (
        <section className="directory-group" key={group.cityId} aria-label={group.city}>
          <div className="d-flex flex-wrap gap-2 align-items-baseline justify-content-between mb-2">
            <h2 className="h5 mb-0 fw-bold caregrid-navy caregrid-hospital-name caregrid-flex-text">
              {group.city} <small>{group.state}</small>
            </h2>
            <div className="d-flex flex-wrap align-items-center column-gap-2 row-gap-1 small text-secondary caregrid-flex-text mw-100">
              <a
                className="caregrid-teal-link fw-semibold"
                href={group.source}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${group.sourceLabel} (opens in a new tab)`}
              >
                Official source ↗
              </a>
              <span className="d-none d-sm-inline" aria-hidden="true">·</span>
              <span>Reviewed {group.reviewedDate}</span>
            </div>
          </div>
          <ul className="directory-list mb-0">
            {group.hospitals.map((hospital) => (
              <li key={hospital.name}>
                <strong className="caregrid-navy">{hospital.name}</strong>
                <span>{hospital.area}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.length > 0 && (
        <p className="text-secondary small mb-0 mt-3">
          Selected listings compiled from public city directories. Live availability unknown.
        </p>
      )}
    </section>
  )
}
