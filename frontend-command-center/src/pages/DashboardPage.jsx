import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import BedGrid from '../components/BedGrid.jsx'
import CityOverview from '../components/CityOverview.jsx'
import OpdQueuePanel from '../components/OpdQueuePanel.jsx'
import StaffNavbar from '../components/StaffNavbar.jsx'
import {
  admitPatientThunk,
  clearActionFeedback,
  dischargeBedThunk,
  holdBed,
  loadCityOverview,
  loadHospitalBeds,
  markBedReadyThunk,
  releaseBedHoldThunk,
} from '../store/bedsSlice.js'

function DashboardPage() {
  const dispatch = useDispatch()
  const user = useSelector((state) => state.auth.user)
  const {
    hospitalData,
    cityData,
    status,
    error,
    lastUpdated,
    holdingBedId,
    admittingBedId,
    releasingBedId,
    dischargingBedId,
    markingReadyBedId,
    actionFeedback,
  } = useSelector((state) => state.beds)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const hospitalCode = user?.hospitalCode || null
  const [activeTab, setActiveTab] = useState('beds')

  useEffect(() => {
    if (!user) {
      return undefined
    }

    if (!isCityAuthority && !hospitalCode) {
      return undefined
    }

    const promise = isCityAuthority
      ? dispatch(loadCityOverview())
      : dispatch(loadHospitalBeds(hospitalCode))

    return () => {
      promise.abort()
    }
  }, [dispatch, user, isCityAuthority, hospitalCode])

  function handleRefresh() {
    if (isCityAuthority) {
      dispatch(loadCityOverview())
    } else if (hospitalCode) {
      dispatch(loadHospitalBeds(hospitalCode))
    }
  }

  const hasLoadedData = isCityAuthority
    ? Boolean(cityData)
    : Boolean(hospitalData)
  const isInitialLoading =
    (status === 'idle' || status === 'loading') && !hasLoadedData
  const isRefreshing = status === 'loading' && hasLoadedData

  return (
    <div className="d-flex flex-column min-vh-100">
      <StaffNavbar />

      <main className="container py-4 py-md-5 flex-grow-1">
        {!isCityAuthority && !hospitalCode ? (
          <div className="alert alert-warning border-0 shadow-sm" role="alert">
            <strong className="d-block">No hospital scope assigned</strong>
            <span className="small">
              Your account does not have an assigned hospital. Contact your
              system administrator to update your staff profile.
            </span>
          </div>
        ) : (
          <>
            {status === 'failed' && error && (
              <div
                className="alert alert-danger d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
                role="alert"
              >
                <div>
                  <strong className="d-block">Unable to load live data</strong>
                  <span className="small">{error}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-danger fw-semibold flex-shrink-0"
                  onClick={handleRefresh}
                >
                  Retry
                </button>
              </div>
            )}

            {!isCityAuthority && (
              <ul className="nav nav-tabs mb-4" role="tablist">
                <li className="nav-item" role="presentation">
                  <button
                    type="button"
                    role="tab"
                    id="tab-beds"
                    aria-selected={activeTab === 'beds'}
                    aria-controls="panel-beds"
                    className={`nav-link fw-semibold ${
                      activeTab === 'beds' ? 'active' : ''
                    }`}
                    onClick={() => setActiveTab('beds')}
                  >
                    Bed Grid
                  </button>
                </li>
                <li className="nav-item" role="presentation">
                  <button
                    type="button"
                    role="tab"
                    id="tab-opd"
                    aria-selected={activeTab === 'opd'}
                    aria-controls="panel-opd"
                    className={`nav-link fw-semibold ${
                      activeTab === 'opd' ? 'active' : ''
                    }`}
                    onClick={() => setActiveTab('opd')}
                  >
                    OPD Queue
                  </button>
                </li>
              </ul>
            )}

            {isCityAuthority ? (
              isInitialLoading ? (
                <section
                  className="card border-0 shadow-sm"
                  role="status"
                  aria-live="polite"
                  aria-busy="true"
                >
                  <div className="card-body py-5 d-flex flex-column align-items-center text-center gap-3">
                    <div
                      className="spinner-border text-primary"
                      aria-hidden="true"
                    />
                    <div>
                      <h1 className="h6 fw-semibold text-dark mb-1">
                        Loading citywide hospital availability…
                      </h1>
                      <p className="text-secondary small mb-0">
                        Fetching live capacity records from the CareGrid Core
                        API.
                      </p>
                    </div>
                  </div>
                </section>
              ) : cityData ? (
                <CityOverview
                  hospitals={cityData.hospitals}
                  updatedAt={cityData.updatedAt}
                  isRefreshing={isRefreshing}
                  onRefresh={handleRefresh}
                />
              ) : null
            ) : activeTab === 'opd' ? (
              <div role="tabpanel" id="panel-opd" aria-labelledby="tab-opd">
                <OpdQueuePanel
                  hospitalCode={hospitalCode}
                  userRole={user?.role}
                />
              </div>
            ) : (
              <div role="tabpanel" id="panel-beds" aria-labelledby="tab-beds">
                {isInitialLoading ? (
                  <section
                    className="card border-0 shadow-sm"
                    role="status"
                    aria-live="polite"
                    aria-busy="true"
                  >
                    <div className="card-body py-5 d-flex flex-column align-items-center text-center gap-3">
                      <div
                        className="spinner-border text-primary"
                        aria-hidden="true"
                      />
                      <div>
                        <h1 className="h6 fw-semibold text-dark mb-1">
                          Loading beds for {hospitalCode}…
                        </h1>
                        <p className="text-secondary small mb-0">
                          Fetching live capacity records from the CareGrid Core
                          API.
                        </p>
                      </div>
                    </div>
                  </section>
                ) : hospitalData ? (
                  <BedGrid
                    hospitalCode={hospitalData.hospitalCode}
                    beds={hospitalData.beds}
                    lastUpdated={lastUpdated}
                    isRefreshing={isRefreshing}
                    onRefresh={handleRefresh}
                    userRole={user?.role}
                    currentUsername={user?.username}
                    holdingBedId={holdingBedId}
                    admittingBedId={admittingBedId}
                    releasingBedId={releasingBedId}
                    dischargingBedId={dischargingBedId}
                    markingReadyBedId={markingReadyBedId}
                    actionFeedback={actionFeedback}
                    onHoldBed={(bedId) => dispatch(holdBed(bedId))}
                    onAdmitPatient={(payload) =>
                      dispatch(admitPatientThunk(payload))
                    }
                    onReleaseHold={(bedId) =>
                      dispatch(releaseBedHoldThunk(bedId))
                    }
                    onDischargeBed={(bedId) =>
                      dispatch(dischargeBedThunk(bedId))
                    }
                    onMarkBedReady={(payload) =>
                      dispatch(markBedReadyThunk(payload))
                    }
                    onDismissFeedback={() => dispatch(clearActionFeedback())}
                  />
                ) : null}
              </div>
            )}
          </>
        )}
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Staff Command Center</span>
          <span>Live Core API · Beds &amp; OPD Queue Operations</span>
        </div>
      </footer>
    </div>
  )
}

export default DashboardPage
