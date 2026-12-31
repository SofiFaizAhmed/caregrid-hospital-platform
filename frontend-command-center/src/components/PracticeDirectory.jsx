import { useEffect, useRef, useState } from 'react'
import { BedReport, ReportTime } from './Reporting.jsx'
import AmbulanceDemoModal from './AmbulanceDemoModal.jsx'
import { PracticeRequest, TripTracker } from './PracticeAmbulance.jsx'
import { usePracticeTrips } from '../hooks/usePracticeTrips.js'
import { usePracticeFeed } from '../hooks/usePracticeFeed.js'
import { fetchPracticeCapacity } from '../services/api.js'
import {
  canRequestHostedTrip, getPracticeRows, hostedPortfolio, practiceCities, practiceNumber, practiceQueue, practiceTripsEnabled,
} from '../utils/practice.js'
import { suggestCityFromLocation } from '../utils/citySuggestion.js'
import { getAmbiguousDirectoryChoices } from '../utils/hospitalDirectory.js'
import { computeCityBedTotals } from '../utils/cityHospitalFeed.js'
import './PracticeDirectory.css'

function Nearby({ cityId, onCity, position, setPosition, signedIn }) {
  const [pending, setPending] = useState(false)
  const [suggestion, setSuggestion] = useState(null)
  const [message, setMessage] = useState('')
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])

  function reset() {
    request.current++
    setPosition(null)
    setPending(false)
    setSuggestion(null)
    setMessage('')
  }

  function locate() {
    reset()
    const id = ++request.current
    if (!navigator.geolocation) {
      setMessage('Location is unavailable in this browser. Choose a city above.')
      return
    }
    setPending(true)
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (id !== request.current) return
      setPending(false)
      const point = { latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy }
      const match = suggestCityFromLocation({ location: point, cityOptions: practiceCities })
      if (!match.city) setMessage(match.message)
      else setSuggestion({ city: match.city, point })
    }, error => {
      if (id !== request.current) return
      setPending(false)
      setMessage(error.code === 1 ? 'Location was denied. Choose a city above.' :
        'Could not locate you. Try again or select a city above.')
    }, { maximumAge: 0, timeout: 10000, enableHighAccuracy: false })
  }

  function accept() {
    const { city, point } = suggestion
    onCity(city.cityId)
    setPosition({ cityId: city.cityId, point })
    setSuggestion(null)
  }

  const active = position?.cityId === cityId
  return (
    <div className="cg-nearby">
      <div aria-live="polite">
        <strong>{active ? 'Nearest mapped hospitals first' : suggestion ? 'Use ' + suggestion.city.name + '?' :
          signedIn ? 'Find hospitals near you?' : 'Search nearby'}</strong>
        <div className="small">{message || (active ?
          'Approximate straight-line distances. Unmapped listings appear last.' :
          'Optional. Location stays in this tab.')}</div>
      </div>
      <div className="d-flex flex-wrap gap-2">
        {suggestion ? <button className="btn btn-primary" onClick={accept}>Confirm city</button> :
          !active && <button className="btn btn-primary" disabled={pending} onClick={locate}>
            {pending ? 'Locating…' : 'Use my location'}</button>}
        {(pending || suggestion || position || signedIn) && <button className="btn btn-light" onClick={() => {
          reset()
          document.getElementById('city-selector')?.focus()
        }}>{active ? 'Clear location' : 'Choose manually'}</button>}
      </div>
    </div>
  )
}

const wards = [['icu', 'ICU'], ['hdu', 'HDU'], ['general', 'General']]
function Numbers({ beds }) {
  return <div className="cg-counts">{wards.map(([key, label]) =>
    <div key={key}><span>{label}</span><strong>{beds[key].available} <small>/ {beds[key].total}</small></strong></div>
  )}</div>
}

function Facility({ row, failed, loading, showDistance, trips }) {
  const [opened, setOpened] = useState(false)
  const { name, area, group, data, distance, site } = row
  const available = data && !failed && !data.publicStatusPaused
  const queue = available && practiceQueue(data)
  const waitingForFeed = loading && !data && !failed
  const canSend = trips && available && (!hostedPortfolio || canRequestHostedTrip(data, failed))
  return (
    <article className="cg-facility">
      <div>
        <h3>{name}</h3>
        <div className="small text-secondary">{area} · {group.city}</div>
        {available && <BedReport report={data.report} />}
        {showDistance && (distance == null ? <small>Distance unavailable</small> :
          <a className="small" href={'https://www.openstreetmap.org/' + site.osm} target="_blank" rel="noreferrer">
            ≈ {distance.toFixed(1)} km away</a>)}
      </div>
      <div>
        <div className="cg-data-label">Sample beds · Available / total</div>
        {available ? <Numbers beds={data.beds} /> :
          <p className="small mb-0">{data?.publicStatusPaused ? 'Updates paused' :
            loading && !failed ? 'Checking…' : 'Sample counts unavailable'}</p>}
      </div>
      <div>
        <div className="small mb-2">
          <strong>OPD · {queue ? queue.estimate : waitingForFeed ? 'Checking…' : 'Unavailable'}</strong>
          {queue && <div className="text-secondary">{queue.summary}</div>}
          {queue && data.report?.queueAt && <small className="text-secondary">Queue activity · <ReportTime value={data.report.queueAt} /></small>}
        </div>
        <button className="btn btn-outline-secondary btn-sm" type="button" aria-haspopup="dialog"
          onClick={() => setOpened(true)}>Preview ambulance</button>
      </div>
      {opened && <AmbulanceDemoModal destination={name} number={practiceNumber(site?.id)}
        onClose={() => setOpened(false)}>
        {practiceTripsEnabled && !trips && <div className="mt-3 small">
          <a href="/login?portal=user">Sign in</a> to try a practice request with staff.
        </div>}
        {canSend && <PracticeRequest feed={trips} code={data.id} onSent={() => {
          setOpened(false)
          requestAnimationFrame(() => document.getElementById('practice-trip')?.focus())
        }} />}
      </AmbulanceDemoModal>}
    </article>
  )
}

export default function PracticeDirectory({ groups, cityId, selectedCity, onCity, clear, signedIn }) {
  const [position, setPosition] = useState(null)
  if (position && position.cityId !== cityId) setPosition(null)
  const { data, checked, busy, error, refresh } = usePracticeFeed(fetchPracticeCapacity, 15000, 'directory')
  const canRequest = practiceTripsEnabled && signedIn
  const trips = usePracticeTrips(null, canRequest)
  const point = position && position.cityId === cityId ? position.point : null
  const rows = getPracticeRows(groups, point, data || [])
  const city = practiceCities.find(c => c.cityId === cityId)
  const cityData = city && data ? getPracticeRows([city], null, data).map(r => r.data).filter(Boolean) : []
  const totals = computeCityBedTotals(cityData)
  const choices = getAmbiguousDirectoryChoices(selectedCity)
  return (
    <section className="cg-directory" aria-label="Hospital results">
      <Nearby key={cityId || selectedCity} cityId={cityId} onCity={onCity} position={position}
        setPosition={setPosition} signedIn={signedIn} />
      {canRequest && <TripTracker feed={trips} />}
      <div className="cg-legend" role="note">
        <div><strong>Practice only</strong> · Real hospital names. Simulated beds, OPD waits and trips. Live availability unknown. No calls or dispatch.</div>
        <div className="d-flex gap-2 align-items-center">
          {checked && <small>Last checked {checked.toLocaleTimeString()}</small>}
          <button className="btn btn-sm btn-link" disabled={busy} onClick={() => refresh()}>Refresh</button>
        </div>
      </div>
      {error && <p className="alert alert-warning" role="alert">Could not refresh. Hospital names remain searchable. Select Refresh to retry.</p>}
      {choices.length > 0 && <div className="mb-3">Which state? {choices.map(c =>
        <button className="btn btn-outline-primary m-1" key={c.cityId} onClick={() => onCity(c.backendName)}>{c.label}</button>)}</div>}
      {point && <p className="small">Map centres © <a href="https://www.openstreetmap.org/copyright" rel="noreferrer" target="_blank">OpenStreetMap contributors</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL</a>. Sample counts do not influence sorting.</p>}
      {city && !error && cityData.length === city.hospitals.length && <div className="cg-summary">
        <div><h2>{city.city}</h2><small>Citywide sample beds · {totals.liveCount} of {cityData.length} reporting</small></div>
        {totals.liveCount > 0 ? <Numbers beds={totals} /> : <span>All updates paused</span>}
      </div>}
      {!rows.length && !choices.length && <div className="py-3">No matches in this selection.
        <button className="btn btn-link" onClick={clear}>Clear filters</button></div>}
      {groups.map(group => <section key={group.cityId} className="mb-4">
        <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-1 my-2">
          <h2>{city ? 'Hospitals' : group.city + ', ' + group.state}</h2>
          <a className="small" href={group.source} target="_blank" rel="noreferrer">Official directory ↗</a>
        </div>
        <div className="cg-rows">
          {rows.filter(r => r.group.cityId === group.cityId).map(row => (
            <Facility key={row.name} row={row} failed={error} loading={busy} showDistance={!!point}
              trips={canRequest ? trips : null} />
          ))}
        </div>
      </section>)}
      <p className="small text-secondary">Bed review is due after 30 minutes without a staff update. Simulated OPD estimates use 10 minutes per waiting receipt divided by active desks, rounded up. Staff manage the queue and city admins set desk counts.</p>
    </section>
  )
}
