import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import BedGrid from '../components/BedGrid.jsx'
import CityOverview from '../components/CityOverview.jsx'
import OpdQueuePanel from '../components/OpdQueuePanel.jsx'
import StaffNavbar from '../components/StaffNavbar.jsx'
import { useIdleLock } from '../hooks/useIdleLock.js'
import {
  admitPatientThunk,
  clearActionFeedback,
  dischargeBedThunk,
  holdBed,
  loadCityOverview,
  loadCityOverviewCities,
  loadHospitalBeds,
  markBedReadyThunk,
  releaseBedHoldThunk,
  selectCityOverviewCity,
  togglePublicVisibilityThunk,
} from '../store/bedsSlice.js'

const PUBLIC_VISIBILITY_ROLES = new Set(['HOSPITAL_ADMIN', 'TRIAGE_NURSE'])

function DashboardPage() {
  const dispatch = useDispatch()
  const user = useSelector((state) => state.auth.user)
  const accessToken = useSelector((state) => state.auth.accessToken)
  const isAuthenticated = Boolean(accessToken && user)
  const {
    isWarning: isIdleWarning,
    remainingSeconds: idleRemainingSeconds,
    resetActivity: handleStaySignedIn,
  } = useIdleLock(isAuthenticated)
  const {
    hospitalData,
    cityOverviewCities,
    cityOverviewCitiesLoading,
    cityOverviewCitiesError,
    cityOverviewSelectedCity,
    cityOverviewLastFetchedAt,
    cityOverviewUpdatedAt,
    cityOverviewHospitals,
    cityOverviewStatus,
    cityOverviewError,
    status,
    error,
    lastUpdated,
    holdingBedId,
    admittingBedId,
    releasingBedId,
    dischargingBedId,
    markingReadyBedId,
    isUpdatingVisibility,
    actionFeedback,
  } = useSelector((state) => state.beds)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const canManagePublicVisibility = PUBLIC_VISIBILITY_ROLES.has(user?.role)
  const hospitalCode = user?.hospitalCode || null
  const [activeTab, setActiveTab] = useState('beds')
  const [showVisibilityModal, setShowVisibilityModal] = useState(false)
  const [visibilityError, setVisibilityError] = useState(null)

  useEffect(() => {
    if (!user) {
      return undefined
    }

    if (isCityAuthority) {
      // Load city choices only — never request unfiltered availability automatically.
      const promise = dispatch(loadCityOverviewCities())
      return () => {
        promise.abort()
      }
    }

    if (!hospitalCode) {
      return undefined
    }

    const promise = dispatch(loadHospitalBeds(hospitalCode))
    return () => {
      promise.abort()
    }
  }, [dispatch, user, isCityAuthority, hospitalCode])

  function handleSelectCityOverview(city) {
    dispatch(selectCityOverviewCity(city))
    if (city && city.trim()) {
      dispatch(loadCityOverview(city))
    }
  }

  function handleRefresh() {
    if (isCityAuthority) {
      if (cityOverviewSelectedCity && cityOverviewSelectedCity.trim()) {
        dispatch(loadCityOverview(cityOverviewSelectedCity))
      }
    } else if (hospitalCode) {
      dispatch(loadHospitalBeds(hospitalCode))
    }
  }

  const hasLoadedData = Boolean(hospitalData)
  const isInitialLoading =
    (status === 'idle' || status === 'loading') && !hasLoadedData
  const isRefreshing = status === 'loading' && hasLoadedData
  const isPublicPaused = Boolean(hospitalData?.publicStatusPaused)

  async function handleConfirmVisibilityChange(reason) {
    if (!hospitalCode) {
      return
    }
    setVisibilityError(null)
    const nextPaused = !isPublicPaused
    const resultAction = await dispatch(
      togglePublicVisibilityThunk({
        hospitalCode,
        paused: nextPaused,
        reason: nextPaused ? reason : '',
      })
    )
    if (togglePublicVisibilityThunk.fulfilled.match(resultAction)) {
      setShowVisibilityModal(false)
      return
    }
    setVisibilityError(
      resultAction.payload?.message ||
        'Unable to update public portal visibility.'
    )
  }

  return (
    <div className="d-flex flex-column min-vh-100">
      <StaffNavbar />

      <main className="container py-4 py-md-5 flex-grow-1">
        {isIdleWarning && (
          <div
            className="alert alert-warning border shadow-sm d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
            role="alert"
            aria-live="assertive"
          >
            <div>
              <strong className="d-block">Inactivity Warning</strong>
              <span className="small">
                Workstation will lock due to inactivity in{' '}
                <strong>{idleRemainingSeconds}s</strong>.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-warning fw-semibold flex-shrink-0"
              onClick={handleStaySignedIn}
            >
              Stay Signed In
            </button>
          </div>
        )}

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
            {!isCityAuthority && status === 'failed' && error && (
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

            {!isCityAuthority && canManagePublicVisibility && hospitalData && (
              <div
                className={`alert ${
                  isPublicPaused ? 'alert-warning' : 'alert-light border'
                } shadow-sm d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2 mb-4`}
                role="status"
                aria-live="polite"
              >
                <div className="d-flex flex-column gap-1">
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <span className="small fw-bold text-dark">
                      Public Portal Visibility
                    </span>
                    <span
                      className={`badge rounded-pill border ${
                        isPublicPaused
                          ? 'bg-warning-subtle text-warning-emphasis border-warning-subtle'
                          : 'bg-success-subtle text-success-emphasis border-success-subtle'
                      }`}
                    >
                      {isPublicPaused ? 'Paused' : 'Live'}
                    </span>
                  </div>
                  <span className="small text-secondary">
                    {isPublicPaused
                      ? hospitalData.publicPauseReason ||
                        'Public bed counts are hidden until you resume live reporting.'
                      : 'Public bed counts for this hospital are currently live on the Public Status Portal.'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm fw-semibold flex-shrink-0 ${
                    isPublicPaused ? 'btn-success' : 'btn-outline-warning'
                  }`}
                  onClick={() => {
                    setVisibilityError(null)
                    setShowVisibilityModal(true)
                  }}
                  disabled={isUpdatingVisibility}
                >
                  {isPublicPaused ? 'Resume Public Feed' : 'Pause Public Feed'}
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
              <CityOverview
                cities={cityOverviewCities}
                citiesLoading={cityOverviewCitiesLoading}
                citiesError={cityOverviewCitiesError}
                selectedCity={cityOverviewSelectedCity}
                hospitals={cityOverviewHospitals}
                status={cityOverviewStatus}
                error={cityOverviewError}
                lastFetchedAt={cityOverviewLastFetchedAt}
                updatedAt={cityOverviewUpdatedAt}
                onSelectCity={handleSelectCityOverview}
                onRefresh={handleRefresh}
              />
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

      {showVisibilityModal && hospitalData && (
        <PublicVisibilityModal
          hospitalCode={hospitalCode}
          isCurrentlyPaused={isPublicPaused}
          isSubmitting={isUpdatingVisibility}
          submitError={visibilityError}
          onConfirm={handleConfirmVisibilityChange}
          onClose={() => {
            if (!isUpdatingVisibility) {
              setVisibilityError(null)
              setShowVisibilityModal(false)
            }
          }}
        />
      )}
    </div>
  )
}

function PublicVisibilityModal({
  hospitalCode,
  isCurrentlyPaused,
  isSubmitting,
  submitError,
  onConfirm,
  onClose,
}) {
  const [reason, setReason] = useState('')
  const pausing = !isCurrentlyPaused

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isSubmitting, onClose])

  function handleSubmit(event) {
    event.preventDefault()
    onConfirm(reason.trim())
  }

  return (
    <>
      <div className="modal-backdrop fade show" aria-hidden="true" />
      <div
        className="modal fade show d-block"
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="public-visibility-modal-title"
        onClick={(event) => {
          if (event.target === event.currentTarget && !isSubmitting) {
            onClose()
          }
        }}
      >
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content border-0 shadow">
            <form onSubmit={handleSubmit} noValidate>
              <div className="modal-header">
                <div>
                  <h2
                    id="public-visibility-modal-title"
                    className="modal-title h5 fw-bold text-dark mb-0"
                  >
                    {pausing
                      ? `Pause Public Feed — ${hospitalCode}`
                      : `Resume Public Feed — ${hospitalCode}`}
                  </h2>
                  <p className="text-secondary small mb-0">
                    Controls public bed count visibility immediately
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-close"
                  aria-label="Close public visibility dialog"
                  onClick={onClose}
                  disabled={isSubmitting}
                />
              </div>

              <div className="modal-body">
                {submitError && (
                  <div className="alert alert-danger py-2 px-3 small" role="alert">
                    {submitError}
                  </div>
                )}

                {pausing ? (
                  <>
                    <p className="small text-dark mb-3">
                      Pausing hides numeric bed counts from the Public Status
                      Portal and excludes this hospital from citywide live
                      totals until resumed. Emergency phone contact remains
                      visible.
                    </p>
                    <div className="mb-2">
                      <label
                        htmlFor="public-pause-reason-input"
                        className="form-label small fw-semibold text-dark mb-1"
                      >
                        Optional public-safe notice (max 160 characters)
                      </label>
                      <input
                        id="public-pause-reason-input"
                        type="text"
                        className="form-control"
                        maxLength={160}
                        placeholder="e.g. Scheduled bed audit in progress."
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        disabled={isSubmitting}
                      />
                      <div className="form-text">
                        Do not enter patient details, staff names, or internal
                        incident notes.
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="small text-dark mb-0">
                    Resuming restores live PostgreSQL bed counts for{' '}
                    <strong>{hospitalCode}</strong> on the Public Status Portal
                    and re-includes this hospital in citywide totals.
                  </p>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={onClose}
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={`btn btn-sm fw-semibold ${
                    pausing ? 'btn-warning' : 'btn-success'
                  }`}
                  disabled={isSubmitting}
                >
                  {isSubmitting
                    ? 'Saving...'
                    : pausing
                      ? 'Confirm Pause'
                      : 'Confirm Resume'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  )
}

export default DashboardPage
