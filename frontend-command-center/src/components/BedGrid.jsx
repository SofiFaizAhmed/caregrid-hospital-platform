import { useEffect, useMemo, useState } from 'react'
import { admitPatientThunk } from '../store/bedsSlice.js'
import AdmissionModal from './AdmissionModal.jsx'

const BED_MANAGEMENT_ROLES = new Set([
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
])

const BED_STATUS_META = {
  AVAILABLE: {
    label: 'Available',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    dotClass: 'bg-success',
  },
  HELD: {
    label: 'Held',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    dotClass: 'bg-warning',
  },
  OCCUPIED: {
    label: 'Occupied',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    dotClass: 'bg-danger',
  },
  CLEANING: {
    label: 'Cleaning',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    dotClass: 'bg-secondary',
  },
}

const WARD_OPTIONS = ['ALL', 'ICU', 'HDU', 'GENERAL']
const STATUS_OPTIONS = ['ALL', 'AVAILABLE', 'HELD', 'OCCUPIED', 'CLEANING']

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
  lastUpdated,
  isRefreshing,
  onRefresh,
  userRole,
  currentUsername,
  holdingBedId,
  admittingBedId,
  actionFeedback,
  onHoldBed,
  onAdmitPatient,
  onDismissFeedback,
}) {
  const [wardFilter, setWardFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [searchQuery, setSearchQuery] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [selectedBedForAdmit, setSelectedBedForAdmit] = useState(null)
  const [modalError, setModalError] = useState(null)

  const canManageBeds = BED_MANAGEMENT_ROLES.has(userRole)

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
      }
    }

    return counts
  }, [beds])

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

      {/* KPI Summary Strip */}
      <section aria-label="Bed status totals" className="row g-3 mb-4">
        <div className="col-6 col-md-4 col-lg">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">Total Beds</div>
              <div className="h3 fw-bold text-dark mb-0">{kpis.total}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-lg">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-success small fw-medium">Available</div>
              <div className="h3 fw-bold text-success mb-0">
                {kpis.available}
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-lg">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-warning-emphasis small fw-medium">Held</div>
              <div className="h3 fw-bold text-warning-emphasis mb-0">
                {kpis.held}
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-4 col-lg">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-danger small fw-medium">Occupied</div>
              <div className="h3 fw-bold text-danger mb-0">{kpis.occupied}</div>
            </div>
          </div>
        </div>
        <div className="col-12 col-md-4 col-lg">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body py-3">
              <div className="text-secondary small fw-medium">Cleaning</div>
              <div className="h3 fw-bold text-secondary mb-0">
                {kpis.cleaning}
              </div>
            </div>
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
            const statusMeta =
              BED_STATUS_META[bed.status] || BED_STATUS_META.CLEANING

            const isHeld = bed.status === 'HELD'
            const expiresMs = bed.holdExpiresAt
              ? new Date(bed.holdExpiresAt).getTime()
              : 0
            const remainingMs = isHeld ? expiresMs - nowMs : 0
            const isHoldExpired = isHeld && (!bed.holdExpiresAt || remainingMs <= 0)
            const isHeldByCaller =
              isHeld && !isHoldExpired && bed.heldBy === currentUsername
            const canHoldThisBed =
              canManageBeds && (bed.status === 'AVAILABLE' || isHoldExpired)
            const canAdmitThisBed =
              canManageBeds &&
              (bed.status === 'AVAILABLE' || isHeldByCaller || isHoldExpired)
            const isHoldingThisBed = holdingBedId === bed.id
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

                    {(canHoldThisBed || canAdmitThisBed) && (
                      <div className="mt-auto pt-2 d-flex flex-column gap-2">
                        {canHoldThisBed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary w-100 fw-semibold d-flex align-items-center justify-content-center gap-2"
                            onClick={() => onHoldBed(bed.id)}
                            disabled={isHoldingThisBed}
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
                            disabled={isHoldingThisBed}
                          >
                            Admit Patient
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
    </div>
  )
}

export default BedGrid
