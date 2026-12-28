import { useRef, useState } from 'react'
import {
  directory,
  directoryCity,
  findHospitals,
  getAmbiguousDirectoryChoices,
  getBackendCityName,
  resolveCanonicalCityId,
} from '../utils/hospitalDirectory.js'

export default function HospitalDirectory({
  savedCity,
  selectedCity: controlledCity,
  onCityChange = null,
  searchQuery: controlledQuery,
  onSearchQueryChange = null,
  onClearFilters = null,
  onFocusCity = null,
  onFocusSearch = null,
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
  const selectedCityId = resolveCanonicalCityId(effectiveCity)
  const ambiguousChoices = getAmbiguousDirectoryChoices(effectiveCity)
  const isAmbiguous = ambiguousChoices.length > 0
  const selectValue = selectedCityId || (effectiveCity ? effectiveCity : '')
  const groups = findHospitals(effectiveCity, query)
  const count = groups.reduce((sum, group) => sum + group.hospitals.length, 0)

  function applyCityChoice(rawCity) {
    const nextValue = getBackendCityName(rawCity)
    if (isCityControlled && typeof onCityChange === 'function') {
      onCityChange(nextValue, { clearSearch: true })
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
      citySelectRef.current?.focus({ preventScroll: true })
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
      queryInputRef.current?.focus({ preventScroll: true })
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
          <div className="d-flex flex-wrap gap-2 align-items-baseline justify-content-between mt-3">
            <span className="fw-semibold" role="status">
              {isAmbiguous
                ? 'Choose a state to view listings'
                : `${count} ${count === 1 ? 'hospital' : 'hospitals'}${
                    groups.length > 1 ? ' across ' + groups.length + ' cities' : ''
                  }`}
            </span>
            {(query || effectiveCity) && (
              <button
                type="button"
                className="btn btn-link caregrid-teal-link p-0"
                onClick={handleClear}
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      )}

      <p className="directory-note" role="note">
        <strong>Live availability unknown.</strong> Confirm services and availability directly with the hospital.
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
                className="btn btn-sm btn-warning fw-semibold"
                onClick={() => handleChooseAmbiguousCity(choice)}
              >
                {choice.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary fw-semibold"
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
            No directory listings for <strong>{effectiveCity}</strong> yet.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary fw-semibold"
            onClick={handleClear}
          >
            Show all cities
          </button>
        </div>
      )}

      {!isAmbiguous && !count && selectedCityId && (
        <p className="mt-3 mb-0 small text-secondary">
          No matching hospitals. Try a shorter name or clear the filters.
        </p>
      )}

      {groups.map((group) => (
        <section className="directory-group" key={group.cityId} aria-label={group.city}>
          <div className="d-flex flex-wrap gap-2 align-items-center justify-content-between mb-2">
            <h2 className="h5 mb-0 fw-bold">{group.city} <small>{group.state}</small></h2>
            <a
              className="caregrid-teal-link small fw-semibold"
              href={group.source}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={'Government directory for ' + group.city + ' (opens in a new tab)'}
            >
              Government directory ↗
            </a>
          </div>
          <ul className="directory-list">
            {group.hospitals.map(([name, area]) => (
              <li key={name}><strong>{name}</strong><span>{area}</span></li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-secondary small mb-0 mt-3">
        Selected listings from government directories. Reviewed 27 December 2026.
      </p>
    </section>
  )
}
