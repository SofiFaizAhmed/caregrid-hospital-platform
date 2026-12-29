import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import './AmbulanceDemoModal.css'

function PracticeTimer() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0')
  return <span className="cg-elapsed">{minutes}:{String(seconds % 60).padStart(2, '0')}</span>
}

// The timer is independent of any explicit request to the practice dashboard.
export default function AmbulanceDemoModal({ destination = 'CareGrid', number = '+91 XXXXX 00000', onClose, children }) {
  const dialog = useRef(null)
  const [connected, setConnected] = useState(false)
  useLayoutEffect(() => {
    const element = dialog.current
    element.showModal()
    const delay = setTimeout(() => setConnected(true), 1500)
    return () => {
      clearTimeout(delay)
      element.close()
    }
  }, [])

  return (
    <dialog className="cg-call" ref={dialog} onCancel={onClose}
      aria-labelledby="cg-call-title" aria-describedby="cg-call-notice">
      <div className="cg-call-top">
        <span className="cg-call-label">Ambulance · Practice call</span>
        <h2 id="cg-call-title">{destination}</h2>
        <p className="cg-call-number" aria-label={'Fictional number ' + number}>{number}</p>
        <div className="cg-call-state">
          <span role="status">{connected ? 'Simulated call connected' : 'Simulating dial…'}</span>
          {connected && <PracticeTimer />}
        </div>
      </div>
      <div className="cg-call-bottom">
        <p id="cg-call-notice">This number is fictional. No one is contacted and no ambulance is sent.</p>
        <button type="button" className="btn btn-danger rounded-pill fw-semibold" onClick={onClose}>
          <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
            <path d="M2 11q10-8 20 0a2 2 0 0 1 .5 2.6l-1.3 2a1.6 1.6 0 0 1-2 .6l-3-1.3a1.5 1.5 0 0 1-.9-1.4v-2a12 12 0 0 0-6.6 0v2a1.5 1.5 0 0 1-.9 1.4l-3 1.3a1.6 1.6 0 0 1-2-.6l-1.3-2A2 2 0 0 1 2 11Z" />
          </svg>
          End call
        </button>
        {children}
      </div>
    </dialog>
  )
}
