import { useState } from 'react'
import { usePracticeTrips } from '../hooks/usePracticeTrips.js'
import AmbulanceDemoModal from './AmbulanceDemoModal.jsx'
import { practiceTripsEnabled } from '../utils/practice.js'

const states = {
  REQUESTED: 'Waiting for staff',
  ASSIGNED: 'Vehicle assigned',
  EN_ROUTE: 'On the way',
  COMPLETED: 'Trip completed',
  CANCELLED: 'Request cancelled',
}

function active(trip) {
  return trip && !['COMPLETED', 'CANCELLED'].includes(trip.state)
}

function Feedback({ feed }) {
  return feed.message && <div className="alert alert-warning small mb-0 mt-2" role="alert">
    {feed.message} <button type="button" className="btn btn-link" onClick={feed.retry}>Refresh status</button>
  </div>
}

export function PracticeRequest({ feed, code, onSent }) {
  const trip = feed.data?.trip
  return <div className="border-top pt-3 mt-3">
    {active(trip) ? <p className="small mb-0">You have a practice request at {trip.hospitalName}.</p> :
      <>
        <p className="small mb-2">Send a request to the practice staff dashboard. Only sample vehicles are used.</p>
        <button type="button" className="btn btn-primary rounded-3" disabled={feed.disabled}
          onClick={async () => {
            if (await feed.submit('request', { hospitalCode: code })) onSent()
          }}>Send practice request</button>
      </>}
    <Feedback feed={feed} />
  </div>
}

export function RequestButton({ site, feed }) {
  const [opened, setOpened] = useState(false)
  return <>
    <button type="button" className="btn btn-outline-primary btn-sm mt-2 caregrid-action-btn"
      aria-haspopup="dialog" onClick={() => setOpened(true)}>Preview ambulance</button>
    {opened && <AmbulanceDemoModal destination={site.name} onClose={() => setOpened(false)}>
      <PracticeRequest feed={feed} code={site.id} onSent={() => {
        setOpened(false)
        requestAnimationFrame(() => document.getElementById('practice-trip')?.focus())
      }} />
    </AmbulanceDemoModal>}
  </>
}

export function TripTracker({ feed }) {
  const trip = feed.data?.trip
  return <div id="practice-trip" tabIndex="-1" aria-live="polite">
    {trip && <section className="bg-white border rounded-3 my-3 p-3" aria-label="Your practice trip">
      <div className="small text-secondary mb-1">Practice ambulance · No real vehicle will arrive</div>
      <h2>{trip.hospitalName}</h2>
      <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
        <strong className="caregrid-navy">{states[trip.state]}{trip.unit && ' · Unit ' + trip.unit}</strong>
        {trip.state === 'REQUESTED' &&
          <button className="btn btn-sm btn-outline-danger" disabled={feed.disabled}
            onClick={() => feed.submit('cancel', { hospitalCode: trip.hospitalCode, tripId: trip.id })}>
            Cancel request
          </button>}
      </div>
    </section>}
    <Feedback feed={feed} />
  </div>
}

const staffActions = {
  REQUESTED: ['accept', 'Accept & assign'],
  ASSIGNED: ['depart', 'Start journey'],
  EN_ROUTE: ['complete', 'Complete trip'],
}

export default function PracticeAmbulance(props) {
  return practiceTripsEnabled ? <Fleet {...props} /> : null
}

function Fleet({ code, manager = false }) {
  const feed = usePracticeTrips(code)
  const { data, disabled, submit } = feed
  const [draft, setDraft] = useState(null)
  const [saved, setSaved] = useState(false)
  const stale = draft && draft.previous !== data?.total

  async function save(event) {
    event.preventDefault()
    if (!draft || stale) return
    if (await submit('resize', { total: Number(draft.value), previous: draft.previous })) {
      setDraft(null)
      setSaved(true)
    }
  }

  return <section className="bg-white border rounded-3 p-3 my-3" aria-label="Practice ambulances">
    <div className="d-flex flex-wrap align-items-baseline gap-2 justify-content-between">
      <h2 className="h6 fw-bold mb-0">Practice ambulances</h2>
      {data && <strong className="caregrid-navy">{data.available} / {data.total} free</strong>}
    </div>
    <Feedback feed={feed} />
    {data && <>
      <div className="small text-secondary mt-1" aria-live="polite">
        {data.waiting} waiting · {data.total - data.available} busy · {data.completed} completed
      </div>
      {manager ? <form className="mt-2" onSubmit={save}>
        <label className="form-label" htmlFor="practice-fleet">Fleet size (0–20)</label>
        <div className="d-flex gap-2">
          <input className="form-control" type="number" min="0" max="20" required id="practice-fleet"
            value={draft?.value ?? data.total} disabled={disabled} onChange={event => {
              setSaved(false)
              setDraft({ value: event.target.value, previous: draft?.previous ?? data.total })
            }} />
          <button className="btn btn-primary text-nowrap"
            disabled={disabled || !draft || stale || Number(draft.value) === data.total}>Save fleet</button>
        </div>
        {stale && <button type="button" className="btn btn-link" onClick={() => setDraft(null)}>
          Fleet changed. Use latest size
        </button>}
        {saved && <small role="status">Practice fleet saved.</small>}
      </form> : data.trips.map(trip => {
        const [action, label] = staffActions[trip.state]
        const full = action === 'accept' && !data.available
        return <div key={trip.id} className="d-flex flex-wrap gap-2 align-items-center mt-2 pt-2 border-top">
          <div className="me-auto">
            <strong>Request {trip.id.slice(0, 6)}</strong>
            <div className="small">{states[trip.state]}{trip.unit && ' · Unit ' + trip.unit}</div>
          </div>
          <button className="btn btn-primary caregrid-action-btn" disabled={disabled || full}
            onClick={() => submit(action, { tripId: trip.id })}>{full ? 'Waiting for a vehicle' : label}</button>
          {action === 'accept' && <button className="btn btn-outline-secondary caregrid-action-btn"
            disabled={disabled} onClick={() => submit('cancel', { tripId: trip.id })}>Decline</button>}
        </div>
      })}
    </>}
  </section>
}
