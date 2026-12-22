import { useEffect, useMemo, useState } from 'react'
import {
  admitPatientThunk,
  dischargeBedThunk,
  markBedReadyThunk,
} from '../store/bedsSlice.js'
import { formatCapacitySummary } from '../utils/adminBedCapacity.js'
import {
  getBedActionPermissions,
  getBedStatusMeta,
} from '../utils/bedActions.js'
import AdmissionModal from './AdmissionModal.jsx'

const WARD_OPTIONS = ['ALL', 'ICU', 'HDU', 'GENERAL']
const STATUS_OPTIONS = [
  'ALL',
  'AVAILABLE',
  'HELD',
  'OCCUPIED',
  'CLEANING',
  'PENDING_CHECK',
]

function formatTimestamp(isoString) {
  if (!isoString) {
    return null
  }
  return new Date(isoString).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function formatCountdown(remainingMs) {
  const clampedSeconds = Math.max(0, Math.min(900, Math.ceil(remainingMs / 1000)))
  const minutes = Math.floor(clampedSeconds / 60)
  const seconds = clampedSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function BedGrid({
  hospitalCode,
  beds,
  capacitySummary,
  pendingCheckCount = 0,
  lastUpdated,
  isRefreshing,
  onRefresh,
  userRole,
  currentUsername,
  holdingBedId,
  admittingBedId,
  releasingBedId,
  dischargingBedId,
  markingReadyBedId,
  actionFeedback,
  onHoldBed,
  onAdmitPatient,
  onReleaseHold,
  onDischargeBed,
  onMarkBedReady,
  onDismissFeedback,
}) {
  const [wardFilter, setWardFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [searchQuery, setSearchQuery] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [selectedBedForAdmit, setSelectedBedForAdmit] = useState(null)
  const [dischargeSnapshot, setDischargeSnapshot] = useState(null)
  const [selectedBedForReady, setSelectedBedForReady] = useState(null)
  const [modalError, setModalError] = useState(null)
  const [lifecycleModalError, setLifecycleModalError] = useState(null)

  const hasHeldBeds = useMemo(
    () => beds.some((bed) => bed.status === 'HELD'),
    [beds]
  )

  useEffect(() => {
    if (!hasHeldBeds) {
      return undefined
    }

    const intervalId = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)

    return () => {
      clearInterval(intervalId)
    }
  }, [hasHeldBeds])

  const kpis = useMemo(() => {
    const counts = {
      total: beds.length,
      available: 0,
      held: 0,
      occupied: 0,
      cleaning: 0,
      pending: 0,
    }

    for (const bed of beds) {
      if (bed.status === 'AVAILABLE') {
        counts.available += 1
      } else if (bed.status === 'HELD') {
        counts.held += 1
      } else if (bed.status === 'OCCUPIED') {
        counts.occupied += 1
      } else if (bed.status === 'CLEANING') {
        counts.cleaning += 1
      } else if (bed.status === 'PENDING_CHECK') {
        counts.pending += 1
      }
    }

    return counts
  }, [beds])

  const formattedCapacity = useMemo(
    () =>
      formatCapacitySummary(
        capacitySummary || {
          physicalCapacity: kpis.total,
          operationalCapacity: Math.max(0, kpis.total - kpis.pending),
          availableCount: kpis.available,
          pendingCount: pendingCheckCount || kpis.pending,
        }
      ),
    [capacitySummary, kpis, pendingCheckCount]
  )

  const filteredBeds = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()

    return beds.filter((bed) => {
      if (wardFilter !== 'ALL' && bed.wardType !== wardFilter) {
        return false
      }
      if (statusFilter !== 'ALL' && bed.status !== statusFilter) {
        return false
      }
      if (needle) {
        const matchesNumber = bed.bedNumber.toLowerCase().includes(needle)
        const matchesWard = bed.wardName.toLowerCase().includes(needle)
        if (!matchesNumber && !matchesWard) {
          return false
        }
      }
      return true
    })
  }, [beds, wardFilter, statusFilter, searchQuery])

  const hasActiveFilters =
    wardFilter !== 'ALL' || statusFilter !== 'ALL' || searchQuery.trim() !== ''

  function handleResetFilters() {
    setWardFilter('ALL')
    setStatusFilter('ALL')
    setSearchQuery('')
  }

  function handleOpenAdmitModal(bed) {
    setModalError(null)
    setSelectedBedForAdmit(bed)
  }

  function handleCloseAdmitModal() {
    if (admittingBedId) {
      return
    }
    setModalError(null)
    setSelectedBedForAdmit(null)
  }

  async function handleConfirmAdmission({ bedId, patientReference, idempotencyKey }) {
    setModalError(null)
    const resultAction = await onAdmitPatient({
      bedId,
      patientReference,
      idempotencyKey,
    })

    if (admitPatientThunk.fulfilled.match(resultAction)) {
      setSelectedBedForAdmit(null)
      return
    }

    if (resultAction.payload?.status === 409) {
      setSelectedBedForAdmit(null)
      return
    }

    setModalError(
      resultAction.payload?.message ||
        'Unable to complete patient admission. You can safely retry.'
    )
  }

  async function handleConfirmDischarge(snapshot) {
    setLifecycleModalError(null)
    const resultAction = await onDischargeBed({
      bedId: snapshot.bedId,
      expectedBedVersion: snapshot.expectedBedVersion,
      admissionId: snapshot.admissionId,
      noActiveAdmissionConfirmed: snapshot.admissionId === null,
    })
    if (
      dischargeBedThunk.fulfilled.match(resultAction) ||
      resultAction.payload?.status === 409
    ) {
      setDischargeSnapshot(null)
      return
    }
    setLifecycleModalError(
      resultAction.payload?.message ||
        'Unable to discharge this bed right now.'
    )
  }

  async function handleConfirmMarkReady({
    bedId,
    cleaningConfirmed,
    staffAndEquipmentReady,
  }) {
    setLifecycleModalError(null)
    const resultAction = await onMarkBedReady({
      bedId,
      cleaningConfirmed,
      staffAndEquipmentReady,
    })
    if (
      markBedReadyThunk.fulfilled.match(resultAction) ||
      resultAction.payload?.status === 409
    ) {
      setSelectedBedForReady(null)
      return
    }
    setLifecycleModalError(
      resultAction.payload?.message ||
        'Unable to mark this bed ready right now.'
    )
  }

  return (
    <div aria-busy={isRefreshing}>
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-3 mb-4">
        <div>
          <h1 className="h3 fw-bold text-dark mb-1">
            Hospital Bed Grid — {hospitalCode}
          </h1>
          <p className="text-secondary small mb-0">
            Live bed state from PostgreSQL with atomic 15-minute holds and
            idempotent patient admissions.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-3">
          {lastUpdated && (
            <span className="text-secondary small" aria-live="polite">
              Updated:{' '}
              <strong className="text-dark">
                {formatTimestamp(lastUpdated)}
              </strong>
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm btn-primary fw-semibold"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh Beds'}
          </button>
        </div>
      </div>

      {/* Action Feedback Banner */}
      {actionFeedback && (
        <div
          className={`alert ${
            actionFeedback.type === 'success'
              ? 'alert-success'
              : actionFeedback.type === 'conflict'
                ? 'alert-warning'
                : 'alert-danger'
          } d-flex align-items-start justify-content-between gap-3 mb-4`}
          role={actionFeedback.type === 'success' ? 'status' : 'alert'}
          aria-live={actionFeedback.type === 'success' ? 'polite' : 'assertive'}
        >
          <span className="small fw-medium">{actionFeedback.message}</span>
          <button
            type="button"
            className="btn-close flex-shrink-0"
            aria-label="Dismiss notification"
            onClick={onDismissFeedback}
          />
        </div>
      )}

      {/* Separated Capacity KPI Cards */}
      <section aria-label="Capacity breakdown" className="row g-3 mb-3">
        <div className="col-6 col-lg-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">
                Physical Capacity
              </div>
              <div className="h3 fw-bold text-dark mb-0">
                {formattedCapacity.physicalCapacity}
              </div>
              <div className="text-secondary small">All registered beds</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-lg-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-primary small fw-medium">
                Operational Capacity
              </div>
              <div className="h3 fw-bold text-primary mb-0">
                {formattedCapacity.operationalCapacity}
              </div>
              <div className="text-secondary small">
                Excludes pending checks
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 col-lg-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-success small fw-medium">
                Available Ready
              </div>
              <div className="h3 fw-bold text-success mb-0">
                {formattedCapacity.availableCount}
              </div>
              <div className="text-secondary small">Verified for patients</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-lg-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-info-emphasis small fw-medium">
                Pending Checks
              </div>
              <div className="h3 fw-bold text-info-emphasis mb-0">
                {formattedCapacity.pendingCount}
              </div>
              <div className="text-secondary small">
                Hidden from public feed
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live Status Counts */}
      <section aria-label="Bed status totals" className="row g-2 mb-4">
        <div className="col-6 col-sm-4 col-lg">
          <div className="bg-white border rounded-2 px-3 py-2 d-flex justify-content-between align-items-center small">
            <span className="text-success fw-medium">Available</span>
            <strong className="text-success">{kpis.available}</strong>
          </div>
        </div>
        <div className="col-6 col-sm-4 col-lg">
          <div className="bg-white border rounded-2 px-3 py-2 d-flex justify-content-between align-items-center small">
            <span className="text-warning-emphasis fw-medium">Held</span>
            <strong className="text-warning-emphasis">{kpis.held}</strong>
          </div>
        </div>
        <div className="col-6 col-sm-4 col-lg">
          <div className="bg-white border rounded-2 px-3 py-2 d-flex justify-content-between align-items-center small">
            <span className="text-danger fw-medium">Occupied</span>
            <strong className="text-danger">{kpis.occupied}</strong>
          </div>
        </div>
        <div className="col-6 col-sm-6 col-lg">
          <div className="bg-white border rounded-2 px-3 py-2 d-flex justify-content-between align-items-center small">
            <span className="text-secondary fw-medium">Cleaning</span>
            <strong className="text-secondary">{kpis.cleaning}</strong>
          </div>
        </div>
        <div className="col-12 col-sm-6 col-lg">
          <div className="bg-white border rounded-2 px-3 py-2 d-flex justify-content-between align-items-center small">
            <span className="text-info-emphasis fw-medium">Pending Check</span>
            <strong className="text-info-emphasis">{kpis.pending}</strong>
          </div>
        </div>
      </section>

      {/* Filter Bar */}
      <section
        className="card border-0 shadow-sm mb-4"
        aria-label="Filter hospital beds"
      >
        <div className="card-body">
          <div className="row g-3 align-items-end">
            <div className="col-12 col-sm-6 col-lg-3">
              <label htmlFor="ward-type-filter" className="form-label small fw-medium">
                Ward Type
              </label>
              <select
                id="ward-type-filter"
                className="form-select form-select-sm"
                value={wardFilter}
                onChange={(event) => setWardFilter(event.target.value)}
              >
                {WARD_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option === 'ALL' ? 'All Wards' : option}
                  </option>
                ))}
              </select>
            </div>

            <div className="col-12 col-sm-6 col-lg-3">
              <label htmlFor="bed-status-filter" className="form-label small fw-medium">
                Bed Status
              </label>
              <select
                id="bed-status-filter"
                className="form-select form-select-sm"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option === 'ALL' ? 'All Statuses' : option}
                  </option>
                ))}
              </select>
            </div>

            <div className="col-12 col-sm-8 col-lg-4">
              <label htmlFor="bed-search-input" className="form-label small fw-medium">
                Search Bed Number or Ward
              </label>
              <input
                id="bed-search-input"
                type="search"
                className="form-control form-control-sm"
                placeholder="e.g. ICU-001"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            <div className="col-12 col-sm-4 col-lg-2 d-grid">
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={handleResetFilters}
                disabled={!hasActiveFilters}
              >
                Reset Filters
              </button>
            </div>
          </div>
        </div>
      </section>

      <div
        className="d-flex justify-content-between align-items-center mb-3"
        aria-live="polite"
      >
        <p className="text-secondary small mb-0">
          Showing <strong className="text-dark">{filteredBeds.length}</strong> of{' '}
          <strong className="text-dark">{beds.length}</strong> beds
        </p>
      </div>

      {/* Bed Cards Grid */}
      {filteredBeds.length === 0 ? (
        <div className="card border-0 shadow-sm">
          <div className="card-body py-5 text-center">
            <h2 className="h6 fw-semibold text-dark mb-1">
              No matching beds found
            </h2>
            <p className="text-secondary small mb-3">
              {beds.length === 0
                ? 'This hospital does not currently have any beds registered.'
                : 'Try adjusting the ward type, status filter, or search text.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary"
                onClick={handleResetFilters}
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="row g-3">
          {filteredBeds.map((bed) => {
            const statusMeta = getBedStatusMeta(bed.status)

            const {
              isPendingCheck,
              isHeld,
              isHoldExpired,
              remainingMs,
              canHoldBed: canHoldThisBed,
              canAdmitBed: canAdmitThisBed,
              canReleaseHold: canReleaseThisHold,
              canDischargeBed: canDischargeThisBed,
              canMarkReadyBed: canMarkReadyThisBed,
            } = getBedActionPermissions({
              bed,
              userRole,
              currentUsername,
              nowMs,
            })
            const isHoldingThisBed = holdingBedId === bed.id
            const isReleasingThisBed = releasingBedId === bed.id
            const isDischargingThisBed = dischargingBedId === bed.id
            const isMarkingReadyThisBed = markingReadyBedId === bed.id
            const isCardBusy =
              isHoldingThisBed ||
              isReleasingThisBed ||
              isDischargingThisBed ||
              isMarkingReadyThisBed
            const hasAnyAction =
              canHoldThisBed ||
              canAdmitThisBed ||
              canReleaseThisHold ||
              canDischargeThisBed ||
              canMarkReadyThisBed
            const heldByLabel =
              bed.heldBy && bed.heldBy === currentUsername
                ? 'Held by you'
                : `Held by ${bed.heldBy || 'another clinician'}`

            return (
              <div key={bed.id} className="col-12 col-sm-6 col-md-4 col-xl-3">
                <article className="card border-0 shadow-sm h-100">
                  <div className="card-body d-flex flex-column gap-2">
                    <div className="d-flex align-items-start justify-content-between gap-2">
                      <div>
                        <h2 className="h6 fw-bold text-dark mb-0">
                          {bed.bedNumber}
                        </h2>
                        <span className="text-secondary small">
                          {bed.wardType} · {bed.wardName}
                        </span>
                      </div>
                      {typeof bed.version === 'number' && (
                        <span className="badge bg-light text-secondary border">
                          v{bed.version}
                        </span>
                      )}
                    </div>

                    <div className="d-flex flex-column gap-1 pt-1">
                      <span
                        className={`badge rounded-pill d-inline-flex align-items-center gap-2 align-self-start px-2 py-1 ${statusMeta.badgeClass}`}
                      >
                        <span
                          className={`status-dot ${statusMeta.dotClass}`}
                          aria-hidden="true"
                        />
                        <span>{statusMeta.label}</span>
                      </span>

                      {isPendingCheck && (
                        <span className="small text-info-emphasis mt-1">
                          Awaiting readiness check — excluded from public counts
                        </span>
                      )}

                      {isHeld && (
                        <div className="small d-flex flex-column gap-0 mt-1">
                          {isHoldExpired ? (
                            <span className="text-danger fw-medium">
                              Hold expired — reclaimable
                            </span>
                          ) : (
                            <>
                              <span className="text-warning-emphasis fw-semibold">
                                {formatCountdown(remainingMs)} remaining
                              </span>
                              <span className="text-secondary">
                                {heldByLabel}
                              </span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {hasAnyAction && (
                      <div className="mt-auto pt-2 d-flex flex-column gap-2">
                        {canHoldThisBed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
                            onClick={() => onHoldBed(bed.id)}
                            disabled={isCardBusy}
                          >
                            {isHoldingThisBed && (
                              <span
                                className="spinner-border spinner-border-sm"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {isHoldingThisBed
                                ? 'Holding...'
                                : isHoldExpired
                                  ? 'Reclaim Hold (15m)'
                                  : 'Hold Bed (15m)'}
                            </span>
                          </button>
                        )}
                        {canAdmitThisBed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary w-100 fw-semibold"
                            onClick={() => handleOpenAdmitModal(bed)}
                            disabled={isCardBusy}
                          >
                            Admit Patient
                          </button>
                        )}
                        {canReleaseThisHold && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-warning w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
                            onClick={() => onReleaseHold(bed.id)}
                            disabled={isCardBusy}
                          >
                            {isReleasingThisBed && (
                              <span
                                className="spinner-border spinner-border-sm"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {isReleasingThisBed
                                ? 'Releasing...'
                                : 'Release Hold'}
                            </span>
                          </button>
                        )}
                        {canDischargeThisBed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-danger w-100 fw-semibold"
                            onClick={() => {
                              setLifecycleModalError(null)
                              // Capture an immutable snapshot at dialog open time.
                              setDischargeSnapshot({
                                bedId: bed.id,
                                bedNumber: bed.bedNumber,
                                wardType: bed.wardType,
                                wardName: bed.wardName,
                                expectedBedVersion: bed.version,
                                admissionId: bed.activeAdmissionId ?? null,
                              })
                            }}
                            disabled={isCardBusy}
                          >
                            Discharge → Cleaning
                          </button>
                        )}
                        {canMarkReadyThisBed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-success w-100 fw-semibold"
                            onClick={() => {
                              setLifecycleModalError(null)
                              setSelectedBedForReady(bed)
                            }}
                            disabled={isCardBusy}
                          >
                            {isPendingCheck
                              ? 'Verify Ready'
                              : 'Confirm Cleaning & Mark Ready'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              </div>
            )
          })}
        </div>
      )}

      {selectedBedForAdmit && (
        <AdmissionModal
          key={selectedBedForAdmit.id}
          bed={selectedBedForAdmit}
          isSubmitting={admittingBedId === selectedBedForAdmit.id}
          submitError={modalError}
          onConfirm={handleConfirmAdmission}
          onClose={handleCloseAdmitModal}
        />
      )}

      {dischargeSnapshot && (
        <DischargeConfirmModal
          key={`${dischargeSnapshot.bedId}-v${dischargeSnapshot.expectedBedVersion}`}
          snapshot={dischargeSnapshot}
          isSubmitting={dischargingBedId === dischargeSnapshot.bedId}
          submitError={lifecycleModalError}
          onConfirm={() => handleConfirmDischarge(dischargeSnapshot)}
          onClose={() => {
            if (!dischargingBedId) {
              setLifecycleModalError(null)
              setDischargeSnapshot(null)
            }
          }}
        />
      )}

      {selectedBedForReady && (
        <MarkReadyModal
          key={selectedBedForReady.id}
          bed={selectedBedForReady}
          isSubmitting={markingReadyBedId === selectedBedForReady.id}
          submitError={lifecycleModalError}
          onConfirm={(flags) =>
            handleConfirmMarkReady({
              bedId: selectedBedForReady.id,
              ...flags,
            })
          }
          onClose={() => {
            if (!markingReadyBedId) {
              setLifecycleModalError(null)
              setSelectedBedForReady(null)
            }
          }}
        />
      )}
    </div>
  )
}

function DischargeConfirmModal({
  snapshot,
  isSubmitting,
  submitError,
  onConfirm,
  onClose,
}) {
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isSubmitting, onClose])

  return (
    <>
      <div className="modal-backdrop fade show" aria-hidden="true" />
      <div
        className="modal fade show d-block"
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="discharge-modal-title"
        onClick={(event) => {
          if (event.target === event.currentTarget && !isSubmitting) {
            onClose()
          }
        }}
      >
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content border-0 shadow">
            <div className="modal-header">
              <div>
                <h2
                  id="discharge-modal-title"
                  className="modal-title h5 fw-bold text-dark mb-0"
                >
                  Discharge Bed — {snapshot.bedNumber}
                </h2>
                <p className="text-secondary small mb-0">
                  {snapshot.wardType} · {snapshot.wardName} · v
                  {snapshot.expectedBedVersion}
                </p>
              </div>
              <button
                type="button"
                className="btn-close"
                aria-label="Close discharge dialog"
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
              <p className="small text-dark mb-2">
                Confirming discharge moves bed{' '}
                <strong>{snapshot.bedNumber}</strong> from{' '}
                <strong>OCCUPIED</strong> to <strong>CLEANING</strong> (guarded
                against version <strong>v{snapshot.expectedBedVersion}</strong>).
              </p>
              {snapshot.admissionId ? (
                <p className="small text-secondary mb-2">
                  Linked active admission ID:{' '}
                  <code className="text-dark">{snapshot.admissionId}</code>
                </p>
              ) : (
                <div className="alert alert-warning py-2 px-3 small mb-2">
                  This is a simulated occupied bed with no linked active
                  admission record. Confirming will transition the bed to{' '}
                  <strong>CLEANING</strong> only.
                </div>
              )}
              <p className="small text-secondary mb-0">
                This bed will stay excluded from public availability counts
                until cleaning and readiness are explicitly confirmed.
              </p>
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
                type="button"
                className="btn btn-sm btn-danger fw-semibold d-inline-flex align-items-center gap-2"
                onClick={onConfirm}
                disabled={isSubmitting}
              >
                {isSubmitting && (
                  <span
                    className="spinner-border spinner-border-sm"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {isSubmitting ? 'Discharging...' : 'Confirm Discharge → Cleaning'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

function MarkReadyModal({
  bed,
  isSubmitting,
  submitError,
  onConfirm,
  onClose,
}) {
  const [cleaningConfirmed, setCleaningConfirmed] = useState(false)
  const [staffAndEquipmentReady, setStaffAndEquipmentReady] = useState(false)
  const [validationError, setValidationError] = useState(null)

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isSubmitting, onClose])

  const inlineError = validationError || submitError
  const canSubmit = cleaningConfirmed && staffAndEquipmentReady && !isSubmitting

  function handleSubmit(event) {
    event.preventDefault()
    if (!cleaningConfirmed || !staffAndEquipmentReady) {
      setValidationError(
        'Confirm both cleaning completion and equipment/staffing readiness.'
      )
      return
    }
    setValidationError(null)
    onConfirm({ cleaningConfirmed, staffAndEquipmentReady })
  }

  return (
    <>
      <div className="modal-backdrop fade show" aria-hidden="true" />
      <div
        className="modal fade show d-block"
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mark-ready-modal-title"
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
                    id="mark-ready-modal-title"
                    className="modal-title h5 fw-bold text-dark mb-0"
                  >
                    {bed.status === 'PENDING_CHECK'
                      ? `Verify Ready — ${bed.bedNumber}`
                      : `Confirm Cleaning & Mark Ready — ${bed.bedNumber}`}
                  </h2>
                  <p className="text-secondary small mb-0">
                    {bed.wardType} · {bed.wardName}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-close"
                  aria-label="Close mark ready dialog"
                  onClick={onClose}
                  disabled={isSubmitting}
                />
              </div>

              <div className="modal-body">
                {inlineError && (
                  <div className="alert alert-danger py-2 px-3 small" role="alert">
                    {inlineError}
                  </div>
                )}

                <div className="form-check mb-2">
                  <input
                    id="confirm-cleaning-checkbox"
                    type="checkbox"
                    className="form-check-input"
                    checked={cleaningConfirmed}
                    onChange={(event) => {
                      setCleaningConfirmed(event.target.checked)
                      if (validationError) {
                        setValidationError(null)
                      }
                    }}
                    disabled={isSubmitting}
                  />
                  <label
                    htmlFor="confirm-cleaning-checkbox"
                    className="form-check-label small fw-semibold text-dark"
                  >
                    Cleaning completed
                  </label>
                </div>

                <div className="form-check mb-3">
                  <input
                    id="confirm-equipment-checkbox"
                    type="checkbox"
                    className="form-check-input"
                    checked={staffAndEquipmentReady}
                    onChange={(event) => {
                      setStaffAndEquipmentReady(event.target.checked)
                      if (validationError) {
                        setValidationError(null)
                      }
                    }}
                    disabled={isSubmitting}
                  />
                  <label
                    htmlFor="confirm-equipment-checkbox"
                    className="form-check-label small fw-semibold text-dark"
                  >
                    Equipment and staffing ready
                  </label>
                </div>

                <div className="alert alert-warning py-2 px-3 small mb-0">
                  These checkboxes record staff attestation only and do not
                  physically verify staffing or equipment.
                </div>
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
                  className="btn btn-sm btn-success fw-semibold d-inline-flex align-items-center gap-2"
                  disabled={!canSubmit}
                >
                  {isSubmitting && (
                    <span
                      className="spinner-border spinner-border-sm"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {isSubmitting ? 'Updating...' : 'Mark Bed Available'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  )
}

export default BedGrid
