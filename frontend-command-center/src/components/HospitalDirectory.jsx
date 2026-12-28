import { useRef, useState } from 'react'
import { directory, directoryCity, findHospitals } from '../utils/hospitalDirectory.js'

export default function HospitalDirectory({ savedCity }) {
  const [city, setCity] = useState(() => directoryCity(savedCity))
  const [query, setQuery] = useState('')
  const queryInputRef = useRef(null)
  const groups = findHospitals(city, query)
  const count = groups.reduce((sum, group) => sum + group.hospitals.length, 0)

  return (
    <section aria-label="Hospital directory" className="hospital-directory">
      <div className="directory-tools">
        <div className="row g-3">
          <div className="col-md-5">
            <label className="form-label fw-semibold" htmlFor="city-selector">City</label>
            <select id="city-selector" className="form-select" value={city}
              onChange={event => { setCity(event.target.value); setQuery('') }}>
              <option value="">All cities</option>
              {directory.map(group => (
                <option key={group.city} value={group.city}>{group.city}, {group.state}</option>
              ))}
            </select>
          </div>
          <div className="col-md-7">
            <label className="form-label fw-semibold" htmlFor="directory-query">Search hospitals</label>
            <input ref={queryInputRef} id="directory-query" type="search" value={query} className="form-control"
              placeholder="Hospital name or neighbourhood" onChange={event => setQuery(event.target.value)} />
          </div>
        </div>
        <div className="d-flex flex-wrap gap-2 align-items-baseline justify-content-between mt-3">
          <span className="fw-semibold" role="status">{count} {count === 1 ? 'hospital' : 'hospitals'}
            {groups.length > 1 && ' across ' + groups.length + ' cities'}
          </span>
          {(query || city) && <button type="button" className="btn btn-link caregrid-teal-link p-0"
            onClick={() => { setCity(''); setQuery(''); queryInputRef.current?.focus({ preventScroll: true }) }}>Clear filters</button>}
        </div>
      </div>
      <p className="directory-note" role="note">
        <strong>Live availability unknown.</strong> Confirm services and availability directly with the hospital.
      </p>
      {savedCity && !directoryCity(savedCity) && !city && (
        <p>Choose a city to narrow the list. Your saved city has no exact match.</p>
      )}
      {!count && <p>No matching hospitals. Try a shorter name or clear the filters.</p>}
      {groups.map(group => (
        <section className="directory-group" key={group.city} aria-label={group.city}>
          <div className="d-flex flex-wrap gap-2 align-items-center justify-content-between mb-2">
            <h2 className="h5 mb-0 fw-bold">{group.city} <small>{group.state}</small></h2>
            <a className="caregrid-teal-link small fw-semibold" href={group.source}
              target="_blank" rel="noopener noreferrer" aria-label={'Government directory for ' + group.city + ' (opens in a new tab)'}>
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
      <p className="text-secondary small">Selected listings from government directories. Reviewed 27 December 2026.</p>
    </section>
  )
}
