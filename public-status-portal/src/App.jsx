import { useEffect, useState } from 'react'
import Navbar from './components/Navbar.jsx'
import SummaryBar from './components/SummaryBar.jsx'
import TokenTracker from './components/TokenTracker.jsx'
import HospitalList from './components/HospitalList.jsx'
import Footer from './components/Footer.jsx'
import { cityAvailability, mockTokens } from './data/mockData.js'
import { fetchCityAvailability } from './services/api.js'
import { deriveHospitalStatus } from './utils/bedStatus.js'

function getFallbackHospitals() {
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
  const [hospitals, setHospitals] = useState([])
  const [tokens, setTokens] = useState(getInitialTokens)
  const [updatedAt, setUpdatedAt] = useState(null)
  const [dataSource, setDataSource] = useState('loading')
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const [updateCount, setUpdateCount] = useState(0)
  const [requestId, setRequestId] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function loadCityAvailability() {
      try {
        const data = await fetchCityAvailability(controller.signal)
        if (controller.signal.aborted) {
          return
        }

        setHospitals(data.hospitals)
        setUpdatedAt(data.updatedAt)
        setDataSource('live')
        setErrorMessage(null)
        setUpdateCount(0)
      } catch (error) {
        if (error.name === 'AbortError' || controller.signal.aborted) {
          return
        }

        setHospitals((prev) =>
          prev.length > 0 ? prev : getFallbackHospitals()
        )
        setUpdatedAt((prev) => prev || cityAvailability.updatedAt)
        setDataSource('fallback')
        setErrorMessage(
          error instanceof Error
            ? error.message
            : 'Unable to reach the CareGrid Core API.'
        )
      } finally {
        if (!controller.signal.aborted) {
          setIsRefreshing(false)
        }
      }
    }

    loadCityAvailability()

    return () => {
      controller.abort()
    }
  }, [requestId])

  const formattedUpdatedAt = updatedAt
    ? new Date(updatedAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'medium',
      })
    : null

  function handleRefreshLiveData() {
    setIsRefreshing(true)
    setRequestId((id) => id + 1)
  }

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

  function handleResetDemoData() {
    setHospitals(getFallbackHospitals())
    setTokens(getInitialTokens())
    setUpdatedAt(cityAvailability.updatedAt)
    setUpdateCount(0)
  }

  const isLoading = dataSource === 'loading'
  const isLive = dataSource === 'live'
  const isFallback = dataSource === 'fallback'

  return (
    <div className="d-flex flex-column min-vh-100">
      <Navbar dataSource={dataSource} />

      <main
        className="container py-4 py-md-5 flex-grow-1"
        aria-busy={isLoading || isRefreshing}
      >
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
            {formattedUpdatedAt && (
              <p className="text-secondary small mb-0" aria-live="polite">
                Last updated:{' '}
                <strong className="text-dark">{formattedUpdatedAt}</strong>
                {isFallback && updateCount > 0 && (
                  <span className="ms-1 text-primary fw-semibold">
                    (Demo tick #{updateCount})
                  </span>
                )}
              </p>
            )}

            <div className="d-flex flex-wrap gap-2">
              {isLive && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary fw-semibold"
                  onClick={handleRefreshLiveData}
                  disabled={isRefreshing}
                >
                  {isRefreshing ? 'Refreshing...' : 'Refresh Live Data'}
                </button>
              )}

              {isFallback && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-warning fw-semibold"
                    onClick={handleRefreshLiveData}
                    disabled={isRefreshing}
                  >
                    {isRefreshing ? 'Retrying...' : 'Retry Live Connection'}
                  </button>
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
                    onClick={handleResetDemoData}
                    disabled={updateCount === 0}
                  >
                    Reset Demo Data
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {isFallback && (
          <div
            className="alert alert-warning d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
            role="status"
            aria-live="polite"
          >
            <div>
              <strong className="d-block">
                Showing offline demo data
              </strong>
              <span className="small">
                Live CareGrid Core API could not be reached. You can continue
                previewing offline data or retry the live connection.
                {errorMessage ? ` (${errorMessage})` : ''}
              </span>
            </div>
          </div>
        )}

        {isLoading ? (
          <section
            className="card border-0 shadow-sm mb-4"
            role="status"
            aria-live="polite"
          >
            <div className="card-body py-5 d-flex flex-column align-items-center text-center gap-3">
              <div className="spinner-border text-primary" aria-hidden="true" />
              <div>
                <h2 className="h6 fw-semibold text-dark mb-1">
                  Loading live hospital availability…
                </h2>
                <p className="text-secondary small mb-0">
                  Fetching anonymous bed totals from the CareGrid Core API.
                </p>
              </div>
            </div>
          </section>
        ) : (
          <>
            <SummaryBar hospitals={hospitals} />

            <p className="text-secondary small mb-2">
              <span className="badge rounded-pill bg-light text-secondary border me-2">
                Preview Data
              </span>
              OPD token lookup uses sample queue tokens until the real-time
              queue service connects in Milestone 3.
            </p>
            <TokenTracker tokens={tokens} />

            <HospitalList hospitals={hospitals} />
          </>
        )}
      </main>

      <Footer dataSource={dataSource} />
    </div>
  )
}

export default App
