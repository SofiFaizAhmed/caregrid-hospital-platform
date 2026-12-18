import { useState } from 'react'
import Navbar from './components/Navbar.jsx'
import SummaryBar from './components/SummaryBar.jsx'
import TokenTracker from './components/TokenTracker.jsx'
import HospitalList from './components/HospitalList.jsx'
import Footer from './components/Footer.jsx'
import { cityAvailability, mockTokens } from './data/mockData.js'
import { deriveHospitalStatus } from './utils/bedStatus.js'

function getInitialHospitals() {
  return cityAvailability.hospitals.map((hospital) => ({
    ...hospital,
    beds: {
      icu: { ...hospital.beds.icu },
      hdu: { ...hospital.beds.hdu },
      general: { ...hospital.beds.general },
    },
    status: deriveHospitalStatus(hospital.beds.icu),
  }))
}

function getInitialTokens() {
  return mockTokens.map((token) => ({ ...token }))
}

function clampBedCount(value, total) {
  return Math.min(total, Math.max(0, value))
}

function randomDelta(maxStep) {
  return Math.floor(Math.random() * (maxStep * 2 + 1)) - maxStep
}

function App() {
  const [hospitals, setHospitals] = useState(getInitialHospitals)
  const [tokens, setTokens] = useState(getInitialTokens)
  const [updatedAt, setUpdatedAt] = useState(cityAvailability.updatedAt)
  const [updateCount, setUpdateCount] = useState(0)

  const formattedUpdatedAt = new Date(updatedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })

  function handleSimulateLiveUpdate() {
    const nowIso = new Date().toISOString()

    setHospitals((prevHospitals) =>
      prevHospitals.map((hospital) => {
        const nextBeds = {
          icu: {
            ...hospital.beds.icu,
            available: clampBedCount(
              hospital.beds.icu.available + randomDelta(1),
              hospital.beds.icu.total
            ),
          },
          hdu: {
            ...hospital.beds.hdu,
            available: clampBedCount(
              hospital.beds.hdu.available + randomDelta(1),
              hospital.beds.hdu.total
            ),
          },
          general: {
            ...hospital.beds.general,
            available: clampBedCount(
              hospital.beds.general.available + randomDelta(4),
              hospital.beds.general.total
            ),
          },
        }

        const nextWaitMins = Math.max(
          5,
          hospital.avgOpdWaitMins + randomDelta(5)
        )

        return {
          ...hospital,
          beds: nextBeds,
          avgOpdWaitMins: nextWaitMins,
          status: deriveHospitalStatus(nextBeds.icu),
        }
      })
    )

    setTokens((prevTokens) =>
      prevTokens.map((token) => {
        if (token.status === 'WAITING') {
          const nextPatientsAhead = Math.max(0, token.patientsAhead - 1)
          const nextWaitMins =
            nextPatientsAhead === 0
              ? 0
              : Math.max(0, token.estimatedWaitMins - 6)

          return {
            ...token,
            patientsAhead: nextPatientsAhead,
            estimatedWaitMins: nextWaitMins,
            status: nextPatientsAhead === 0 ? 'IN_CONSULTATION' : 'WAITING',
            lastUpdated: nowIso,
          }
        }

        if (token.status === 'IN_CONSULTATION') {
          return {
            ...token,
            status: 'COMPLETED',
            patientsAhead: 0,
            estimatedWaitMins: 0,
            lastUpdated: nowIso,
          }
        }

        return token
      })
    )

    setUpdatedAt(nowIso)
    setUpdateCount((count) => count + 1)
  }

  function handleResetData() {
    setHospitals(getInitialHospitals())
    setTokens(getInitialTokens())
    setUpdatedAt(cityAvailability.updatedAt)
    setUpdateCount(0)
  }

  return (
    <div className="d-flex flex-column min-vh-100">
      <Navbar />

      <main className="container py-4 py-md-5 flex-grow-1">
        <div className="d-flex flex-column flex-lg-row align-items-lg-end justify-content-between gap-3 mb-4">
          <div>
            <h1 className="h3 fw-bold text-dark mb-1">
              Live City Hospital Availability
            </h1>
            <p className="text-secondary small mb-0">
              Anonymous real-time bed counts and estimated OPD wait times across
              participating hospitals.
            </p>
          </div>

          <div className="d-flex flex-column align-items-lg-end gap-2">
            <p
              className="text-secondary small mb-0"
              aria-live="polite"
            >
              Last updated:{' '}
              <strong className="text-dark">{formattedUpdatedAt}</strong>
              {updateCount > 0 && (
                <span className="ms-1 text-primary fw-semibold">
                  (Live tick #{updateCount})
                </span>
              )}
            </p>

            <div className="d-flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-sm btn-primary fw-semibold"
                onClick={handleSimulateLiveUpdate}
              >
                Simulate Live Update
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={handleResetData}
                disabled={updateCount === 0}
              >
                Reset Data
              </button>
            </div>
          </div>
        </div>

        <SummaryBar hospitals={hospitals} />

        <TokenTracker tokens={tokens} />

        <HospitalList hospitals={hospitals} />
      </main>

      <Footer />
    </div>
  )
}

export default App
