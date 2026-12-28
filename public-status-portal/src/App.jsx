import { useCallback, useEffect, useReducer, useRef } from 'react'
import Navbar from './components/Navbar.jsx'
import SummaryBar from './components/SummaryBar.jsx'
import TokenTracker from './components/TokenTracker.jsx'
import HospitalList from './components/HospitalList.jsx'
import Footer from './components/Footer.jsx'
import { cityAvailability } from './data/mockData.js'
import { fetchCityAvailability } from './services/api.js'
import {
  BED_FEED_POLL_INTERVAL_MS,
  INITIAL_BED_FEED_STATE,
  bedFeedReducer,
  formatPortalTimestamp,
} from './utils/bedFeed.js'
import { deriveHospitalStatus } from './utils/bedStatus.js'

function clampBedCount(value, total) {
  return Math.min(total, Math.max(0, value))
}

function randomDelta(maxStep) {
  return Math.floor(Math.random() * (maxStep * 2 + 1)) - maxStep
}

function App() {
  const [feed, dispatch] = useReducer(bedFeedReducer, INITIAL_BED_FEED_STATE)
  const requestSeqRef = useRef(0)
  const activeControllerRef = useRef(null)
  const modeRef = useRef(feed.mode)

  useEffect(() => {
    modeRef.current = feed.mode
  }, [feed.mode])

  const abortActiveRequest = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort()
      activeControllerRef.current = null
    }
  }, [])

  const fetchLiveAvailability = useCallback(async () => {
    if (modeRef.current === 'demo') {
      return
    }

    abortActiveRequest()
    const controller = new AbortController()
    activeControllerRef.current = controller

    const requestSeq = requestSeqRef.current + 1
    requestSeqRef.current = requestSeq
    dispatch({ type: 'REQUEST_START', requestSeq })

    try {
      const payload = await fetchCityAvailability(controller.signal)
      if (controller.signal.aborted) {
        return
      }
      dispatch({
        type: 'REQUEST_SUCCESS',
        requestSeq,
        payload,
        fetchedAt: new Date().toISOString(),
      })
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        return
      }
      dispatch({
        type: 'REQUEST_FAILURE',
        requestSeq,
        errorMessage:
          error instanceof Error
            ? error.message
            : 'Unable to reach the CareGrid Core API.',
      })
    } finally {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null
      }
    }
  }, [abortActiveRequest])

  const isDemo = feed.mode === 'demo'

  useEffect(() => {
    if (isDemo) {
      abortActiveRequest()
      return undefined
    }

    let intervalId = null

    function startPolling() {
      if (intervalId !== null) {
        return
      }
      intervalId = window.setInterval(() => {
        if (
          document.visibilityState === 'visible' &&
          modeRef.current !== 'demo'
        ) {
          fetchLiveAvailability()
        }
      }, BED_FEED_POLL_INTERVAL_MS)
    }

    function stopPolling() {
      if (intervalId !== null) {
        window.clearInterval(intervalId)
        intervalId = null
      }
    }

    function handleVisibilityChange() {
      if (modeRef.current === 'demo') {
        stopPolling()
        return
      }
      if (document.visibilityState === 'hidden') {
        stopPolling()
      } else if (document.visibilityState === 'visible') {
        fetchLiveAvailability()
        startPolling()
      }
    }

    // Load immediately on mount or when returning from Simulation.
    if (document.visibilityState !== 'hidden') {
      fetchLiveAvailability()
      startPolling()
    } else {
      fetchLiveAvailability()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      abortActiveRequest()
    }
  }, [isDemo, fetchLiveAvailability, abortActiveRequest])

  function handleEnterDemoMode() {
    abortActiveRequest()
    const nextRequestSeq = requestSeqRef.current + 1
    requestSeqRef.current = nextRequestSeq
    modeRef.current = 'demo'
    dispatch({
      type: 'ENTER_DEMO',
      demoHospitals: cityAvailability.hospitals,
      demoUpdatedAt: cityAvailability.updatedAt,
      nextRequestSeq,
    })
  }

  function handleExitDemoMode() {
    abortActiveRequest()
    const nextRequestSeq = requestSeqRef.current + 1
    requestSeqRef.current = nextRequestSeq
    modeRef.current = 'loading'
    dispatch({ type: 'EXIT_DEMO', nextRequestSeq })
  }

  function handleSimulateDemoUpdate() {
    const nowIso = new Date().toISOString()
    const nextHospitals = feed.hospitals.map((hospital) => {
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

      return {
        ...hospital,
        beds: nextBeds,
        avgOpdWaitMins: Math.max(5, hospital.avgOpdWaitMins + randomDelta(5)),
        status: deriveHospitalStatus(nextBeds.icu),
      }
    })

    dispatch({
      type: 'DEMO_UPDATE',
      hospitals: nextHospitals,
      updatedAt: nowIso,
    })
  }

  function handleResetDemo() {
    dispatch({
      type: 'DEMO_RESET',
      demoHospitals: cityAvailability.hospitals,
      demoUpdatedAt: cityAvailability.updatedAt,
    })
  }

  const isLoading = feed.mode === 'loading'
  const isLive = feed.mode === 'live'
  const isStale = feed.mode === 'stale'
  const isOffline = feed.mode === 'offline'

  const formattedLastChecked = formatPortalTimestamp(feed.lastFetchedAt)
  const formattedServerUpdated = formatPortalTimestamp(feed.serverUpdatedAt)

  return (
    <div className="d-flex flex-column min-vh-100">
      <Navbar dataSource={feed.mode} />

      <main
        className="container py-4 py-md-5 flex-grow-1"
        aria-busy={isLoading || feed.isRefreshing}
      >
        <div className="d-flex flex-column flex-lg-row align-items-lg-end justify-content-between gap-3 mb-4">
          <div>
            <h1 className="h3 fw-bold text-dark mb-1">
              Simulated bed availability · Fictional hospitals
            </h1>
            <p className="text-secondary small mb-0">
              Anonymous bed availability and live OPD queue tracking across
              participating hospitals.
            </p>
          </div>

          <div className="d-flex flex-column align-items-lg-end gap-2">
            {(formattedLastChecked || formattedServerUpdated) && (
              <div className="text-secondary small text-lg-end" aria-live="polite">
                {formattedLastChecked && (
                  <p className="mb-0">
                    Last checked (API):{' '}
                    <strong className="text-dark">{formattedLastChecked}</strong>
                  </p>
                )}
                {formattedServerUpdated && (
                  <p className="mb-0">
                    {isDemo ? 'Sample data updated:' : 'Hospital data updated:'}{' '}
                    <strong className="text-dark">
                      {formattedServerUpdated}
                    </strong>
                    {isDemo && feed.demoTick > 0 && (
                      <span className="ms-1 text-primary fw-semibold">
                        (Update #{feed.demoTick})
                      </span>
                    )}
                  </p>
                )}
              </div>
            )}

            <div className="d-flex flex-wrap gap-2">
              {isLive && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary fw-semibold"
                  onClick={fetchLiveAvailability}
                  disabled={feed.isRefreshing}
                >
                  {feed.isRefreshing ? 'Refreshing...' : 'Refresh Now'}
                </button>
              )}

              {isStale && (
                <button
                  type="button"
                  className="btn btn-sm btn-warning fw-semibold"
                  onClick={fetchLiveAvailability}
                  disabled={feed.isRefreshing}
                >
                  {feed.isRefreshing ? 'Retrying...' : 'Retry Now'}
                </button>
              )}

              {isOffline && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger fw-semibold"
                    onClick={fetchLiveAvailability}
                    disabled={feed.isRefreshing}
                  >
                    {feed.isRefreshing
                      ? 'Retrying...'
                      : 'Retry Live Connection'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary fw-semibold"
                    onClick={handleEnterDemoMode}
                  >
                    View Simulation (Fictional Data)
                  </button>
                </>
              )}

              {isDemo && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary fw-semibold"
                    onClick={handleExitDemoMode}
                  >
                    Return to Live API
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary"
                    onClick={handleSimulateDemoUpdate}
                  >
                    Simulate Live Update
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    onClick={handleResetDemo}
                    disabled={feed.demoTick === 0}
                  >
                    Reset simulation
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {isStale && (
          <div
            className="alert alert-warning d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
            role="alert"
          >
            <div>
              <strong className="d-block">
                Stale Data — Unable to reach server
              </strong>
              <span className="small">
                Showing the last known live hospital snapshot while auto-retry
                continues. Please confirm directly with the hospital before
                traveling.
                {formattedLastChecked
                  ? ` Last checked: ${formattedLastChecked}.`
                  : ''}
                {formattedServerUpdated
                  ? ` Server data updated: ${formattedServerUpdated}.`
                  : ''}
                {feed.errorMessage ? ` (${feed.errorMessage})` : ''}
              </span>
            </div>
          </div>
        )}

        {isOffline && (
          <div
            className="alert alert-danger d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
            role="alert"
          >
            <div>
              <strong className="d-block">
                Live bed availability is currently unavailable — please contact
                hospitals directly
              </strong>
              <span className="small">
                No sample or cached bed counts are shown automatically. Retry
                the live connection or opt into Simulation to preview fictional
                sample data.
                {feed.errorMessage ? ` (${feed.errorMessage})` : ''}
              </span>
            </div>
          </div>
        )}

        {isDemo && (
          <div
            className="alert alert-primary d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
            role="status"
            aria-live="polite"
          >
            <div>
              <strong className="d-block">
                Simulation (Fictional Sample Data — Live Polling Paused)
              </strong>
              <span className="small">
                You are viewing fictional hospital records for preview only.
                Select &ldquo;Return to Live API&rdquo; to resume live updates.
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
        ) : isOffline ? (
          <>
            <TokenTracker />
            <section
              className="card border border-danger-subtle shadow-sm p-4 text-center"
              aria-labelledby="offline-hospitals-heading"
            >
              <h2
                id="offline-hospitals-heading"
                className="h5 fw-bold text-dark mb-2"
              >
                Hospital bed list unavailable
              </h2>
              <p className="text-secondary small mb-3">
                We could not load live bed counts from the CareGrid Core API,
                so no bed counts are displayed here. Call hospitals directly for
                urgent bed availability.
              </p>
              <div className="d-flex flex-wrap justify-content-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-danger fw-semibold"
                  onClick={fetchLiveAvailability}
                  disabled={feed.isRefreshing}
                >
                  {feed.isRefreshing
                    ? 'Retrying...'
                    : 'Retry Live Connection'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary fw-semibold"
                  onClick={handleEnterDemoMode}
                >
                  View Simulation (Fictional Data)
                </button>
              </div>
            </section>
          </>
        ) : (
          <>
            <SummaryBar hospitals={feed.hospitals} isStale={isStale} />

            <TokenTracker />

            <HospitalList
              hospitals={feed.hospitals}
              serverUpdatedAt={feed.serverUpdatedAt}
              isStale={isStale}
            />
          </>
        )}
      </main>

      <Footer dataSource={feed.mode} />
    </div>
  )
}

export default App
