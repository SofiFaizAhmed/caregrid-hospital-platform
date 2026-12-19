import { useEffect } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import BedGrid from '../components/BedGrid.jsx'
import CityOverview from '../components/CityOverview.jsx'
import StaffNavbar from '../components/StaffNavbar.jsx'
import {
  admitPatientThunk,
  clearActionFeedback,
  holdBed,
  loadCityOverview,
  loadHospitalBeds,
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
    actionFeedback,
  } = useSelector((state) => state.beds)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const hospitalCode = user?.hospitalCode || null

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
                      {isCityAuthority
                        ? 'Loading citywide hospital availability…'
                        : `Loading beds for ${hospitalCode}…`}
                    </h1>
                    <p className="text-secondary small mb-0">
                      Fetching live capacity records from the CareGrid Core API.
                    </p>
                  </div>
                </div>
              </section>
            ) : isCityAuthority && cityData ? (
              <CityOverview
                hospitals={cityData.hospitals}
                updatedAt={cityData.updatedAt}
                isRefreshing={isRefreshing}
                onRefresh={handleRefresh}
              />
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
                actionFeedback={actionFeedback}
                onHoldBed={(bedId) => dispatch(holdBed(bedId))}
                onAdmitPatient={(payload) =>
                  dispatch(admitPatientThunk(payload))
                }
                onDismissFeedback={() => dispatch(clearActionFeedback())}
              />
            ) : null}
          </>
        )}
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Staff Command Center</span>
          <span>Live Core API · Atomic Hold &amp; Idempotent Admit (M3-Step 4)</span>
        </div>
      </footer>
    </div>
  )
}

export default DashboardPage
