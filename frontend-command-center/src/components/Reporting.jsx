import { useState } from 'react'
import { useStore } from 'react-redux'
import { confirmBedCounts } from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import { loadHospitalBeds } from '../store/bedsSlice.js'
import './Reporting.css'

const stamp = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

export function ReportTime({ value }) {
  return value && <time dateTime={value}>{stamp.format(new Date(value))}</time>
}

export function BedReport({ report }) {
  if (!report?.bedAt) return <span className="cg-report">Awaiting staff update</span>
  return <span className={'cg-report ' + (report.reviewDue ? 'cg-overdue' : 'cg-current')}>
    {report.reviewDue ? 'Bed review due' : report.bedAction === 'confirmed' ? 'Staff confirmed beds' : 'Staff updated beds'}
    {' · '}<ReportTime value={report.bedAt} />
  </span>
}

export function StaffReport({ site, queue, snapshot, editable, disabled, onPending }) {
  const store = useStore()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirmedAt, setConfirmedAt] = useState(null)
  const beds = snapshot?.hospitalCode === site.id ? snapshot.beds : null
  const pending = beds?.filter(b => b.status === 'PENDING_CHECK').length
  async function confirm() {
    if (!editable || disabled || !beds?.length || pending || saving) return
    setSaving(true)
    setNotice('')
    try {
      const result = await executeWithAuthRefresh(store, token => confirmBedCounts(token, site.id, beds))
      setConfirmedAt(result.confirmedAt)
    } catch (err) {
      setNotice(err.message || 'Could not confirm the counts. Refresh and try again.')
      if (store.getState().auth.user?.hospitalCode === site.id) {
        store.dispatch(loadHospitalBeds({ hospitalCode: site.id, quiet: true }))
      }
    } finally {
      setSaving(false)
    }
  }
  return <section className="cg-handoff mb-3" aria-label="Staff handover">
    <div className="cg-split">
      <div>
        <h2>{pending ? 'Check new beds' : 'Visitor view'}</h2>
        <div>{site.publicStatusPaused ? 'Public updates paused' :
          queue ? `OPD · ${queue.estimate} · ${queue.summary}` : 'OPD unavailable'}</div>
        {!site.publicStatusPaused && <BedReport report={site.report} />}
      </div>
      {pending > 0 ? <button type="button" className="btn btn-outline-primary" onClick={onPending}>
        Show pending beds ({pending})
      </button> : editable && !site.publicStatusPaused && site.report?.reviewDue && beds?.length > 0 &&
        <button type="button" className="btn btn-primary" disabled={disabled || saving}
          onClick={confirm}>{saving ? 'Saving…' : 'Confirm bed counts'}</button>}
    </div>
    {pending > 0 ? <small>Visitors see each new bed after a nurse verifies readiness.</small>
      : editable && !site.publicStatusPaused && site.report?.reviewDue && <small>Check the grid first. Confirm only if the counts are correct.</small>}
    {notice && <div className="small mt-1" role="alert">{notice}</div>}
    {!site.publicStatusPaused && !pending && !site.report?.reviewDue && confirmedAt && confirmedAt === site.report?.bedAt &&
      <div className="small mt-1" role="status">Bed counts confirmed. Quantities unchanged.</div>}
  </section>
}

function pendingCount(site) {
  return site.wards.reduce((sum, w) => sum + w.pendingCount, 0)
}

export function CityInbox({ sites, choose }) {
  const pending = sites.reduce((sum, site) => sum + pendingCount(site), 0)
  const paused = sites.filter(site => site.paused).length
  const due = sites.filter(site => !site.paused && site.report?.reviewDue).length
  const rank = site => site.paused ? 0 : pendingCount(site) ? 1 : site.report?.reviewDue ? 2 : 3
  return <section className="cg-handoff" aria-label="City reports">
    <h2>Hospital reports</h2>
    <p className="small mb-2">{pending} beds pending · {paused} feeds paused · {due} sites due for review</p>
    <p className="small">Check with staff after 30 minutes without a bed update. Select a hospital to manage capacity.</p>
    {[...sites].sort((a, b) => rank(a) - rank(b)).map(site => (
      <button type="button" className="cg-site-link" key={site.code} onClick={() => choose(site.code)}>
        <span><strong>{site.name}</strong>
          <span className="d-block">{site.paused ? 'Feed paused' : <BedReport report={site.report} />}</span>
          {pendingCount(site) > 0 && <small>{pendingCount(site)} pending readiness</small>}
        </span>
        <span aria-hidden="true">→</span>
      </button>
    ))}
  </section>
}

export function CityActivity({ site, back }) {
  return <section className="cg-handoff mb-3" aria-label="Recent changes">
    <div className="cg-split">
      <h2>Recent changes</h2>
      <button className="btn btn-link btn-sm" type="button" onClick={back}>All hospitals</button>
    </div>
    <BedReport report={site.report} />
    <div className="small my-2">Enabled accounts · Nurses {site.team.nurses} · Doctors {site.team.doctors}</div>
    {!site.team.nurses && <div className="small mb-2">Ask the operator to assign a nurse for readiness checks.</div>}
    {site.activity.length ? <ol className="cg-log">
      {site.activity.map((event, i) => <li key={event.at + '-' + i}>
        <div><strong>{event.change}</strong><small className="d-block">{event.role} · {event.by}</small></div>
        <ReportTime value={event.at} />
      </li>)}
    </ol> : <p className="small mb-0">No recorded staff or admin changes yet.</p>}
  </section>
}
