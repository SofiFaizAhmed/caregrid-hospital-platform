import { watchChanges } from '../utils/feedChanges.js'
import { StaffReport } from '../components/Reporting.jsx'
import { usePracticeFeed } from '../hooks/usePracticeFeed.js'
import { fetchPracticeCapacity } from '../services/api.js'
import CityCapacity from '../components/CityCapacity.jsx'
import { hostedListing, hostedPortfolio, localPractice, practiceQueue } from '../utils/practice.js'
import PracticeAmbulance from '../components/PracticeAmbulance.jsx'
import { practiceSites } from '../utils/practiceSites.js'
import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import AddBedsPanel from '../components/AddBedsPanel.jsx'
import AuditHistoryPanel from '../components/AuditHistoryPanel.jsx'
import BedGrid from '../components/BedGrid.jsx'
import CityOverview from '../components/CityOverview.jsx'
import HospitalSettingsPanel from '../components/HospitalSettingsPanel.jsx'
import OpdQueuePanel from '../components/OpdQueuePanel.jsx'
import { invitationsEnabled } from '../utils/authPortal.js'
import StaffInvitationsPanel from '../components/StaffInvitationsPanel.jsx'
import {
  QUIET_REFRESH_INTERVAL_MS,
  shouldRunQuietRefresh,
} from '../utils/quietRefresh.js'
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
  markBedsMutated,
  releaseBedHoldThunk,
  selectCityOverviewCity,
  togglePublicVisibilityThunk,
} from '../store/bedsSlice.js'

const PUBLIC_VISIBILITY_ROLES = new Set(['HOSPITAL_ADMIN', 'TRIAGE_NURSE'])

function StaffPracticeStatus({ code, snapshot, editable, disabled, onPending }) {
  const { data, error, refresh } = usePracticeFeed(fetchPracticeCapacity, 15000, 'directory')
  const site = data?.find(item => item.id === code)
  if (error) return <p role="alert">Visitor view unavailable. <button className="btn btn-link" onClick={() => refresh(true)}>Retry</button></p>
  if (!site) return null
  const queue = practiceQueue(site)
  return <>
    {hostedPortfolio && <h1 className="h4 fw-bold mb-3">{hostedListing(code)?.name ?? site.name} · Practice</h1>}
    <StaffReport site={site} queue={queue} snapshot={snapshot} onPending={onPending}
      editable={editable} disabled={disabled} />
  </>
}

function DashboardPage() {
  const dispatch = useDispatch()
  const user = useSelector((state) => state.auth.user)
  const accessToken = useSelector((state) => state.auth.accessToken)
  const sessionId = useSelector((state) => state.auth.sessionId)
  const isAuthenticated = Boolean(accessToken && user)
  const {
    isWarning: isIdleWarning,
    remainingSeconds: idleRemainingSeconds,
    resetActivity: handleStaySignedIn,
  } = useIdleLock(isAuthenticated)
  const {
    hospitalData,
    pendingCheckCount,
    capacitySummary,
    wards,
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
    isStale,
    isQuietRefreshing,
    lastCheckedAt,
    lastServerUpdatedAt,
    holdingBedId,
    admittingBedId,
    releasingBedId,
    dischargingBedId,
    markingReadyBedId,
    isUpdatingVisibility,
    actionFeedback,
  } = useSelector((state) => state.beds)

  const isCityAuthority = user?.role === 'CITY_AUTHORITY'
  const isHospitalAdmin = user?.role === 'HOSPITAL_ADMIN'
  const canManagePublicVisibility = PUBLIC_VISIBILITY_ROLES.has(user?.role)
  const hospitalCode = user?.hospitalCode || null
  const [activeTab, selectTab] = useState('beds')
  const [pendingRequest, setPendingRequest] = useState(0)
  function setActiveTab(tab) {
    setPendingRequest(0)
    selectTab(tab)
  }
  const [showVisibilityModal, setShowVisibilityModal] = useState(false)
  const [visibilityError, setVisibilityError] = useState(null)

  const resolvedTab =
    !isHospitalAdmin &&
    (activeTab === 'add-beds' ||
      activeTab === 'audit' ||
      activeTab === 'settings')
      ? 'beds'
      : activeTab

  useEffect(() => {
    if (!user) {
      return undefined
    }

    if (isCityAuthority && user.managedCityId) return undefined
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

  const isAnyBedActionInFlight = Boolean(
    holdingBedId ||
      admittingBedId ||
      releasingBedId ||
      dischargingBedId ||
      markingReadyBedId ||
      isUpdatingVisibility
  )

  useEffect(() => {
    if (isCityAuthority || !isAuthenticated || !hospitalCode || resolvedTab !== 'beds') {
      return undefined
    }

    const triggerQuietRefresh = () => {
      const canRun = shouldRunQuietRefresh({
        isAuthenticated,
        isVisible:
          typeof document !== 'undefined'
            ? document.visibilityState === 'visible'
            : true,
        activeTab: resolvedTab,
        targetTab: 'beds',
        hasScope: Boolean(hospitalCode),
        isInFlight:
          status === 'loading' || isQuietRefreshing || isAnyBedActionInFlight,
      })
      if (canRun) {
        dispatch(loadHospitalBeds({ hospitalCode, quiet: true }))
      }
    }

    const unwatch = watchChanges(triggerQuietRefresh, topic => topic === 'beds')
    const intervalId = window.setInterval(
      triggerQuietRefresh,
      QUIET_REFRESH_INTERVAL_MS
    )
    window.addEventListener('focus', triggerQuietRefresh)
    document.addEventListener('visibilitychange', triggerQuietRefresh)

    return () => {
      unwatch()
      window.clearInterval(intervalId)
      window.removeEventListener('focus', triggerQuietRefresh)
      document.removeEventListener('visibilitychange', triggerQuietRefresh)
    }
  }, [
    dispatch,
    isCityAuthority,
    isAuthenticated,
    hospitalCode,
    resolvedTab,
    status,
    isQuietRefreshing,
    isAnyBedActionInFlight,
  ])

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
        <p className="small fw-semibold text-secondary" role="note">Simulation · Use fictional records only.</p>
        {localPractice && hospitalCode && <h1 className="h4 fw-bold mb-3">
          {practiceSites.find(site => site.id === hospitalCode)?.name}
        </h1>}
        {(localPractice || hostedPortfolio) && hospitalCode && <StaffPracticeStatus
          key={'report-' + sessionId + '-' + hospitalCode} code={hospitalCode} snapshot={hospitalData}
          onPending={() => {
            selectTab('beds')
            setPendingRequest(request => request + 1)
          }}
          editable={canManagePublicVisibility && resolvedTab === 'beds'}
          disabled={isStale || status !== 'succeeded' || isAnyBedActionInFlight || isQuietRefreshing} />}
        {hospitalCode && ['TRIAGE_NURSE', 'DOCTOR'].includes(user.role) &&
          <PracticeAmbulance key={sessionId + '-' + hospitalCode} code={hospitalCode} />}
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
            {!isCityAuthority && status === 'failed' && error && !isStale && (
              <div
                className="alert alert-danger d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
                role="alert"
              >
                <div>
                  <strong className="d-block">Unable to load hospital data</strong>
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
                      Visitor updates
                    </span>
                    <span
                      className={`badge rounded-pill border ${
                        isPublicPaused
                          ? 'bg-warning-subtle text-warning-emphasis border-warning-subtle'
                          : 'bg-success-subtle text-success-emphasis border-success-subtle'
                      }`}
                    >
                      {isPublicPaused ? 'Paused' : 'Sharing'}
                    </span>
                  </div>
                  <span className="small text-secondary">
                    {isPublicPaused
                      ? hospitalData.publicPauseReason ||
                        'Bed counts and OPD estimates are hidden until you resume reporting.'
                      : 'Visitors can see simulated beds and OPD estimates.'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm fw-semibold flex-shrink-0 ${
                    isPublicPaused ? 'btn-success' : 'btn-outline-dark'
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
              <ul
                className="nav nav-pills flex-nowrap overflow-auto gap-1 pb-2 mb-4 border-bottom"
                role="tablist"
                aria-label="Workspace sections"
              >
                <li className="nav-item flex-shrink-0" role="presentation">
                  <button
                    type="button"
                    role="tab"
                    id="tab-beds"
                    aria-selected={resolvedTab === 'beds'}
                    aria-controls="panel-beds"
                    className={`nav-link btn-sm fw-semibold text-nowrap ${
                      resolvedTab === 'beds' ? 'active' : ''
                    }`}
                    onClick={() => setActiveTab('beds')}
                  >
                    Beds
                  </button>
                </li>
                <li className="nav-item flex-shrink-0" role="presentation">
                  <button
                    type="button"
                    role="tab"
                    id="tab-opd"
                    aria-selected={resolvedTab === 'opd'}
                    aria-controls="panel-opd"
                    className={`nav-link btn-sm fw-semibold text-nowrap ${
                      resolvedTab === 'opd' ? 'active' : ''
                    }`}
                    onClick={() => setActiveTab('opd')}
                  >
                    OPD Queue
                  </button>
                </li>
                {isHospitalAdmin && (
                  <>
                    <li className="nav-item flex-shrink-0" role="presentation">
                      <button
                        type="button"
                        role="tab"
                        id="tab-add-beds"
                        aria-selected={resolvedTab === 'add-beds'}
                        aria-controls="panel-add-beds"
                        className={`nav-link btn-sm fw-semibold text-nowrap ${
                          resolvedTab === 'add-beds' ? 'active' : ''
                        }`}
                        onClick={() => setActiveTab('add-beds')}
                      >
                        Add Beds
                      </button>
                    </li>
                    <li className="nav-item flex-shrink-0" role="presentation">
                      <button
                        type="button"
                        role="tab"
                        id="tab-audit"
                        aria-selected={resolvedTab === 'audit'}
                        aria-controls="panel-audit"
                        className={`nav-link btn-sm fw-semibold text-nowrap ${
                          resolvedTab === 'audit' ? 'active' : ''
                        }`}
                        onClick={() => setActiveTab('audit')}
                      >
                        Audit Log
                      </button>
                    </li>
                    <li className="nav-item flex-shrink-0" role="presentation">
                      <button
                        type="button"
                        role="tab"
                        id="tab-settings"
                        aria-selected={resolvedTab === 'settings'}
                        aria-controls="panel-settings"
                        className={`nav-link btn-sm fw-semibold text-nowrap ${
                          resolvedTab === 'settings' ? 'active' : ''
                        }`}
                        onClick={() => setActiveTab('settings')}
                      >
                        Settings
                      </button>
                    </li>
                  </>
                )}
              </ul>
            )}

            {isCityAuthority && user.managedCityId ? (
              <CityCapacity key={sessionId} cityId={user.managedCityId} />
            ) : isCityAuthority ? (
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
            ) : resolvedTab === 'opd' ? (
              <div role="tabpanel" id="panel-opd" aria-labelledby="tab-opd">
                <OpdQueuePanel
                  hospitalCode={hospitalCode}
                  userRole={user?.role}
                />
              </div>
            ) : resolvedTab === 'add-beds' && isHospitalAdmin ? (
              <div
                role="tabpanel"
                id="panel-add-beds"
                aria-labelledby="tab-add-beds"
              >
                <AddBedsPanel
                  hospitalCode={hospitalCode}
                  wards={wards}
                  isLoadingWards={isInitialLoading}
                  onBedsCreated={() => {
                    dispatch(markBedsMutated())
                    handleRefresh()
                  }}
                />
              </div>
            ) : resolvedTab === 'audit' && isHospitalAdmin ? (
              <div role="tabpanel" id="panel-audit" aria-labelledby="tab-audit">
                <AuditHistoryPanel
                  key={`${sessionId}-${hospitalCode}`}
                  hospitalCode={hospitalCode}
                />
              </div>
            ) : resolvedTab === 'settings' && isHospitalAdmin ? (
              <div
                role="tabpanel"
                id="panel-settings"
                aria-labelledby="tab-settings"
              >
                <HospitalSettingsPanel
                  key={`${sessionId}-${hospitalCode}`}
                  hospitalCode={hospitalCode}
                />
                {invitationsEnabled && (
                  <StaffInvitationsPanel
                    key={`invites-${sessionId}-${hospitalCode}`}
                    hospitalCode={hospitalCode}
                  />
                )}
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
                          Fetching simulated availability for this hospital.
                        </p>
                      </div>
                    </div>
                  </section>
                ) : hospitalData ? (
                  <BedGrid
                    key={pendingRequest}
                    focusPending={pendingRequest > 0}
                    hospitalCode={hospitalData.hospitalCode}
                    beds={hospitalData.beds}
                    capacitySummary={capacitySummary}
                    pendingCheckCount={pendingCheckCount}
                    lastCheckedAt={lastCheckedAt}
                    lastServerUpdatedAt={lastServerUpdatedAt}
                    isRefreshing={isRefreshing}
                    isStale={isStale}
                    staleError={error}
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
          <span>CareGrid Hospital Workspace</span>
          <span>Simulated beds and OPD queues</span>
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
                    Controls what visitors see on their next refresh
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
                      Visitors will still see this hospital in the directory. Its bed
                      counts and OPD estimate will be hidden, and its beds will be
                      excluded from city totals until reporting resumes.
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
                    Resuming restores simulated bed counts and OPD estimates for{' '}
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
