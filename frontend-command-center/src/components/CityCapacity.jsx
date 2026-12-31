import { CityActivity, CityInbox } from './Reporting.jsx'
import { hostedListing } from '../utils/practice.js'
import { useCallback, useState } from 'react'
import { useStore } from 'react-redux'
import { fetchCityCapacity, updatePracticeDesks } from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import { usePracticeFeed } from '../hooks/usePracticeFeed.js'
import { getBackendCityName } from '../utils/hospitalDirectory.js'
import AddBedsPanel from './AddBedsPanel.jsx'
import PracticeAmbulance from './PracticeAmbulance.jsx'

function PracticeDesks({ hospital, refresh, disabled }) {
  const store = useStore()
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const count = hospital.practiceDesks
  const stale = draft && draft.previous !== count
  async function save(event) {
    event.preventDefault()
    if (!draft || stale || saving || disabled) return
    setSaving(true)
    try {
      await executeWithAuthRefresh(store, token => updatePracticeDesks(token, {
        hospitalCode: hospital.code, desks: Number(draft.value), previous: draft.previous,
      }))
      setDraft(null)
      setNotice('Saved. Staff and visitors will see the new desk count on refresh.')
      refresh(true)
    } catch (err) {
      setNotice(err.message || 'Unable to save. Refresh capacity and try again.')
      refresh(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form onSubmit={save} className="bg-white border rounded p-3">
      <label className="form-label fw-semibold" htmlFor="practice-desks">Staffed OPD desks · {count} active</label>
      <div className="d-flex gap-2">
        <input className="form-control" type="number" id="practice-desks" min="1" max="20"
          value={draft?.value ?? count} required disabled={saving || disabled}
          onChange={event => {
            setDraft({ previous: draft?.previous ?? count, value: event.target.value })
            setNotice('')
          }} />
        <button className="btn btn-primary text-nowrap" disabled={saving || disabled || !draft || stale || Number(draft.value) === count}>
          Save desks
        </button>
      </div>
      <small className="text-secondary">Each waiting receipt adds 10 minutes of simulated work, shared across active desks.</small>
      {stale && <button type="button" className="btn btn-link" onClick={() => setDraft(null)}>
        Count changed. Use latest count
      </button>}
      {notice && <div role="status" className="small mt-2">{notice}</div>}
    </form>
  )
}

export default function CityCapacity({ cityId }) {
  const store = useStore()
  const [code, setCode] = useState('')
  const load = useCallback(async signal => {
    const result = await executeWithAuthRefresh(store, token => fetchCityCapacity(token, signal))
    if (result.cityId !== cityId) throw Error('Wrong city')
    return result.hospitals.map(hospital => {
      const label = hostedListing(hospital.code, cityId)
      return label ? { ...hospital, name: label.name, area: label.area } : hospital
    })
  }, [cityId, store])
  const { data, checked, error, busy, refresh } = usePracticeFeed(load)
  const hospital = data?.find(h => h.code === code)
  function selectReport(nextCode) {
    setCode(nextCode)
    document.getElementById('capacity-site')?.focus()
  }
  return (
    <section>
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
        <div>
          <p className="text-secondary mb-1">City administrator · Practice capacity</p>
          <h1 className="h4 fw-bold">{getBackendCityName(cityId)}</h1>
        </div>
        <div className="d-flex align-items-center flex-wrap gap-2">
          {checked && <small className="text-secondary">Last checked {checked.toLocaleTimeString()}</small>}
          <button type="button" className="btn btn-outline-primary caregrid-action-btn"
            disabled={busy} onClick={() => refresh()}>Refresh capacity</button>
        </div>
      </div>
      {error && <p role="alert" className="alert alert-warning">Capacity could not be refreshed. Retry before adding beds.</p>}
      {!data && busy && <p role="status">Loading hospitals…</p>}
      {data && <div className="row g-3">
        <div className="col-12 col-lg-4">
          <label htmlFor="capacity-site" className="form-label fw-semibold">Hospital · {data.length} in your city</label>
          <select id="capacity-site" className="form-select mb-3" value={code}
            onChange={e => setCode(e.target.value)}>
            <option value="">Choose a hospital</option>
            {data.map(h => <option key={h.code} value={h.code}>{h.name} · {h.area}</option>)}
          </select>
          {hospital && <>
            <h2 className="h5">{hospital.name}</h2>
            <p>{hospital.area}{hospital.paused && ' · Public feed paused'}</p>
            <table className="table small">
              <caption>Only verified beds count toward public totals.</caption>
              <thead><tr><th>Ward</th><th>Available / total</th><th>Pending</th></tr></thead>
              <tbody>{hospital.wards.map(w => <tr key={w.id}><th>{w.wardType}</th>
                <td>{w.availableCount} / {w.operationalCapacity}</td><td>{w.pendingCount}</td></tr>)}</tbody>
            </table>
            {hospital.practiceDesks && <PracticeDesks key={hospital.code} hospital={hospital}
              disabled={error} refresh={refresh} />}
            <fieldset disabled={error}>
              <PracticeAmbulance key={'fleet-' + hospital.code} code={hospital.code} manager />
            </fieldset>
          </>}
        </div>
        <div className="col-12 col-lg-8">
          {hospital?.activity && <CityActivity site={hospital} back={() => selectReport('')} />}
          {hospital ? <fieldset disabled={error} className="border rounded bg-white p-3">
            <AddBedsPanel key={hospital.code} hospitalCode={hospital.code}
              wards={hospital.wards} onBedsCreated={() => refresh(true)} />
          </fieldset> : data.some(site => site.report) ?
            <CityInbox sites={data} choose={selectReport} /> : <p className="bg-white border rounded p-4">Select a hospital to review its wards and allocate beds. Its staff will check each new bed before visitors see it.</p>}
        </div>
      </div>}
    </section>
  )
}
