import { useState } from 'react'
import { practiceAccount, practiceCities } from '../utils/practice.js'
import { practiceSites } from '../utils/practiceSites.js'

const defaultCity = 'chhatrapati-sambhajinagar-mh'

export default function PracticeLogin({ portal, busy, onOpen }) {
  const [cityId, setCityId] = useState(defaultCity)
  const [siteId, setSiteId] = useState('')
  const [role, setRole] = useState('nurse')
  const hospitals = practiceSites.filter(site => site.cityId === cityId)
  const chosen = hospitals.find(site => site.id === siteId) ?? hospitals[0]
  const username = practiceAccount(portal, cityId, chosen?.id, role)
  const dashboard = { user: 'visitor', staff: role, admin: 'city' }[portal]

  return (
    <form onSubmit={event => {
      event.preventDefault()
      if (username && !busy) onOpen({ practiceUsername: username })
    }}>
      {portal !== 'user' && (
        <div className="caregrid-auth-field">
          <label className="form-label fw-medium small caregrid-navy mb-1" htmlFor="practice-city">City</label>
          <select className="form-select" id="practice-city" value={cityId} disabled={busy}
            onChange={event => {
              setCityId(event.target.value)
              setSiteId('')
            }}>
            {practiceCities.map(city => (
              <option key={city.cityId} value={city.cityId}>
                {city.cityId === defaultCity ? 'Aurangabad, Maharashtra' : city.city}
              </option>
            ))}
          </select>
        </div>
      )}
      {portal === 'staff' && (
        <>
          <div className="caregrid-auth-field">
            <label className="form-label fw-medium small caregrid-navy mb-1" htmlFor="practice-hospital">Hospital</label>
            <select className="form-select" id="practice-hospital" value={chosen?.id ?? ''}
              onChange={event => setSiteId(event.target.value)} disabled={busy}>
              {hospitals.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </select>
            {chosen?.name.length > 30 && <p className="form-text mb-0">{chosen.name}</p>}
          </div>
          <div className="caregrid-auth-field">
            <label className="form-label fw-medium small caregrid-navy mb-1" htmlFor="practice-role">Staff role</label>
            <select className="form-select" id="practice-role" value={role}
              onChange={event => setRole(event.target.value)} disabled={busy}>
              <option value="nurse">Nurse</option>
              <option value="doctor">Doctor</option>
            </select>
          </div>
        </>
      )}
      <button type="submit" className="btn btn-primary w-100 fw-semibold" disabled={busy || !username}>
        {busy ? 'Opening…' : `Open ${dashboard} dashboard`}
      </button>
    </form>
  )
}
