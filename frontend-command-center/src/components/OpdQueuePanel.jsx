import { watchChanges } from '../utils/feedChanges.js'
import { useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { loadHospitalBeds } from '../store/bedsSlice.js'
import {
  callNextTokenThunk,
  clearIssuedReceipt,
  clearOpdFeedback,
  issueTokenThunk,
  loadHospitalOpdQueues,
  loadQueueTokens,
  selectQueue,
  updateTokenThunk,
} from '../store/opdSlice.js'
import { formatOpdStatusLabel, formatRoleLabel } from '../utils/healthcareLabels.js'
import {
  QUIET_REFRESH_INTERVAL_MS,
  formatRefreshTimestamps,
  shouldRunQuietRefresh,
} from '../utils/quietRefresh.js'

const QUEUE_MANAGE_ROLES = new Set([
  'TRIAGE_NURSE',
  'DOCTOR',
  'HOSPITAL_ADMIN',
])

const CONSULTATION_ROLES = new Set(['DOCTOR', 'HOSPITAL_ADMIN'])

const PRIORITY_META = {
  NORMAL: {
    label: 'Normal',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  },
  URGENT: {
    label: 'Urgent',
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
  },
  EMERGENCY: {
    label: 'Emergency',
    badgeClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
  },
}

const STATUS_META = {
  WAITING: {
    label: 'Waiting',
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
  },
  CALLED: {
    label: 'Called',
    badgeClass: 'bg-primary-subtle text-primary-emphasis border-primary-subtle',
  },
  TEMPORARILY_UNAVAILABLE: {
    label: formatOpdStatusLabel('TEMPORARILY_UNAVAILABLE'),
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
  },
  IN_CONSULTATION: {
    label: formatOpdStatusLabel('IN_CONSULTATION'),
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
  },
  COMPLETED: {
    label: 'Completed',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  },
  CANCELLED: {
    label: 'Cancelled',
    badgeClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
  },
}

const RECEIPT_NOTICE =
  'Keep this tracking code private. Use it to check your queue status. Your position may change if other patients need urgent care. Please listen for your token and speak to the reception desk if you need help.'

function OpdQueuePanel({ hospitalCode, userRole }) {
  const dispatch = useDispatch()
  const {
    queues,
    selectedQueueId,
    tokens,
    queuesStatus,
    tokensStatus,
    queuesError,
    tokensError,
    isStale,
    isQuietRefreshingQueues,
    isQuietRefreshingTokens,
    isIssuing,
    isCallingNext,
    updatingTokenId,
    lastIssuedReceipt,
    actionFeedback,
    lastCheckedAt,
    lastServerUpdatedAt,
  } = useSelector((state) => state.opd)
  const isAuthenticated = useSelector(
    (state) => Boolean(state.auth.accessToken && state.auth.user)
  )
  const isBedsInFlight = useSelector(
    (state) =>
      state.beds.status === 'loading' ||
      state.beds.isQuietRefreshing ||
      state.beds.isUpdatingVisibility
  )

  const [patientRef, setPatientRef] = useState('')
  const [priority, setPriority] = useState('NORMAL')
  const [formError, setFormError] = useState('')
  const [receiptCopyState, setReceiptCopyState] = useState('') // '' | 'copied' | 'failed'
  const [statusViewFilter, setStatusViewFilter] = useState('ALL') // 'ALL' | 'CALLED'
  const selectedQueueIdRef = useRef(selectedQueueId)

  useEffect(() => {
    selectedQueueIdRef.current = selectedQueueId
  }, [selectedQueueId])

  const canManageQueue = QUEUE_MANAGE_ROLES.has(userRole)
  const canRunConsultation = CONSULTATION_ROLES.has(userRole)

  useEffect(() => {
    if (!hospitalCode || !canManageQueue) {
      return undefined
    }
    const promise = dispatch(loadHospitalOpdQueues(hospitalCode))
    return () => {
      promise.abort()
    }
  }, [dispatch, hospitalCode, canManageQueue])

  useEffect(() => {
    if (!selectedQueueId || !canManageQueue) {
      return undefined
    }
    const promise = dispatch(loadQueueTokens(selectedQueueId))
    return () => {
      promise.abort()
    }
  }, [dispatch, selectedQueueId, canManageQueue])

  useEffect(() => {
    if (!hospitalCode || !canManageQueue || !isAuthenticated) {
      return undefined
    }

    const triggerQuietRefresh = () => {
      const canRun = shouldRunQuietRefresh({
        isAuthenticated,
        isVisible:
          typeof document !== 'undefined'
            ? document.visibilityState === 'visible'
            : true,
        activeTab: 'opd',
        targetTab: 'opd',
        hasScope: Boolean(hospitalCode),
        isInFlight:
          queuesStatus === 'loading' ||
          tokensStatus === 'loading' ||
          isQuietRefreshingQueues ||
          isQuietRefreshingTokens ||
          isIssuing ||
          isCallingNext ||
          Boolean(updatingTokenId),
      })
      if (!canRun) {
        return
      }
      dispatch(loadHospitalOpdQueues({ hospitalCode, quiet: true }))
      if (selectedQueueIdRef.current) {
        dispatch(
          loadQueueTokens({
            queueId: selectedQueueIdRef.current,
            quiet: true,
          })
        )
      }
      if (!isBedsInFlight) {
        dispatch(loadHospitalBeds({ hospitalCode, quiet: true }))
      }
    }

    const unwatch = watchChanges(triggerQuietRefresh, topic => topic === 'beds' || topic === 'queue')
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
    hospitalCode,
    canManageQueue,
    isAuthenticated,
    queuesStatus,
    tokensStatus,
    isQuietRefreshingQueues,
    isQuietRefreshingTokens,
    isIssuing,
    isCallingNext,
    updatingTokenId,
    isBedsInFlight,
  ])

  if (!canManageQueue) {
    return (
      <section className="card border-0 shadow-sm p-4" role="status">
        <h2 className="h5 fw-bold text-dark mb-1">OPD Queue Access</h2>
        <p className="text-secondary small mb-0">
          Your role ({formatRoleLabel(userRole)}) does not have permission to view or
          manage OPD queues. Contact your hospital administrator if you need
          access.
        </p>
      </section>
    )
  }

  const selectedQueue =
    queues.find((queue) => queue.id === selectedQueueId) ?? null
  const activeCalledInList = tokens.filter((t) => t.status === 'CALLED').length
  const selectedCalledCount =
    tokensStatus === 'succeeded'
      ? activeCalledInList
      : Number(selectedQueue?.calledCount ?? 0)
  const visibleTokens =
    statusViewFilter === 'CALLED'
      ? tokens.filter((t) => t.status === 'CALLED')
      : tokens
  const isRefreshing =
    queuesStatus === 'loading' || tokensStatus === 'loading'
  const { lastCheckedLabel, lastUpdatedLabel } = formatRefreshTimestamps({
    lastCheckedAt,
    lastServerUpdatedAt,
  })

  function handleRefresh() {
    if (hospitalCode) {
      dispatch(loadHospitalOpdQueues(hospitalCode))
    }
    if (selectedQueueId) {
      dispatch(loadQueueTokens(selectedQueueId))
    }
  }

  function handleCallNext() {
    if (!selectedQueueId) {
      return
    }
    dispatch(callNextTokenThunk(selectedQueueId))
  }

  function handleSelectQueue(nextQueueId) {
    if (nextQueueId === selectedQueueId) {
      return
    }
    selectedQueueIdRef.current = nextQueueId
    setPatientRef('')
    setPriority('NORMAL')
    setFormError('')
    setReceiptCopyState('')
    setStatusViewFilter('ALL')
    dispatch(selectQueue(nextQueueId))
  }

  async function handleCopyTrackingCode() {
    const code = lastIssuedReceipt?.trackingCode
    if (!code) {
      return
    }
    try {
      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        throw new Error('Clipboard unavailable')
      }
      await navigator.clipboard.writeText(code)
      setReceiptCopyState('copied')
    } catch {
      setReceiptCopyState('failed')
    }
  }

  async function handleIssueSubmit(event) {
    event.preventDefault()
    if (!selectedQueueId || isStale) {
      setFormError('Refresh the queue before issuing a new token.')
      return
    }

    const cleanedRef = patientRef.trim()
    if (!cleanedRef) {
      setFormError('Enter an anonymous patient reference before issuing a token.')
      return
    }

    const submittedQueueId = selectedQueueId
    setFormError('')
    setReceiptCopyState('')
    const result = await dispatch(
      issueTokenThunk({
        queueId: submittedQueueId,
        patientReference: cleanedRef,
        priority,
      })
    )
    // Only reset draft when completion still belongs to the active department.
    if (
      issueTokenThunk.fulfilled.match(result) &&
      result.payload?.queueId === selectedQueueIdRef.current
    ) {
      setPatientRef('')
      setPriority('NORMAL')
    }
  }

  function handleTokenUpdate(tokenId, payload) {
    dispatch(
      updateTokenThunk({
        tokenId,
        queueId: selectedQueueId,
        ...payload,
      })
    )
  }

  function renderTokenActions(token, isBusy, { fullWidth = false } = {}) {
    const btnSize = fullWidth ? 'btn-sm flex-grow-1' : 'btn-sm'
    if (token.status === 'WAITING') {
      return (
        <>
          {token.priority !== 'EMERGENCY' && (
            <button
              type="button"
              className={`btn ${btnSize} btn-outline-danger`}
              disabled={isBusy}
              onClick={() =>
                handleTokenUpdate(token.id, { priority: 'EMERGENCY' })
              }
            >
              Escalate to Emergency
            </button>
          )}
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-secondary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'CANCELLED' })}
          >
            Cancel
          </button>
        </>
      )
    }

    if (token.status === 'CALLED') {
      return (
        <>
          {canRunConsultation && (
            <button
              type="button"
              className={`btn ${btnSize} btn-success`}
              disabled={isBusy}
              onClick={() =>
                handleTokenUpdate(token.id, { status: 'IN_CONSULTATION' })
              }
            >
              Start Consultation
            </button>
          )}
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-warning`}
            disabled={isBusy}
            onClick={() =>
              handleTokenUpdate(token.id, { status: 'TEMPORARILY_UNAVAILABLE' })
            }
          >
            Mark Unavailable
          </button>
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-primary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'WAITING' })}
          >
            Re-queue
          </button>
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-secondary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'CANCELLED' })}
          >
            Cancel
          </button>
        </>
      )
    }

    if (token.status === 'TEMPORARILY_UNAVAILABLE') {
      return (
        <>
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-primary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'WAITING' })}
          >
            Re-queue
          </button>
          <button
            type="button"
            className={`btn ${btnSize} btn-primary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'CALLED' })}
          >
            Recall
          </button>
          <button
            type="button"
            className={`btn ${btnSize} btn-outline-secondary`}
            disabled={isBusy}
            onClick={() => handleTokenUpdate(token.id, { status: 'CANCELLED' })}
          >
            Cancel
          </button>
        </>
      )
    }

    if (token.status === 'IN_CONSULTATION') {
      return canRunConsultation ? (
        <button
          type="button"
          className={`btn ${btnSize} btn-success`}
          disabled={isBusy}
          onClick={() => handleTokenUpdate(token.id, { status: 'COMPLETED' })}
        >
          Complete Visit
        </button>
      ) : (
        <span className="small text-secondary">Doctor action</span>
      )
    }

    return <span className="small text-secondary">&mdash;</span>
  }

  return (
    <section aria-labelledby="opd-panel-heading">
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-2 mb-3">
        <div>
          <h1 id="opd-panel-heading" className="h4 fw-bold text-dark mb-1">
            OPD Queue — {hospitalCode}
          </h1>
          <p className="text-secondary small mb-0">
            Issue anonymous queue tokens, prioritize emergencies, and call the
            next patient.
          </p>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <div
            className="d-flex flex-wrap align-items-center gap-2 small text-secondary"
            aria-live="polite"
          >
            {lastCheckedLabel && (
              <span>
                Last checked:{' '}
                <strong className="text-dark">{lastCheckedLabel}</strong>
              </span>
            )}
            {lastUpdatedLabel && (
              <span>
                Last updated:{' '}
                <strong className="text-dark">{lastUpdatedLabel}</strong>
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-sm btn-outline-primary fw-semibold"
            onClick={handleRefresh}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {isStale && (
        <div
          className="alert alert-warning d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-3"
          role="alert"
        >
          <div>
            <strong className="d-block">
              Showing outdated queue data — actions paused
            </strong>
            <span className="small">
              The latest refresh failed. Refresh this queue before issuing or
              updating tokens.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-warning fw-semibold flex-shrink-0"
            onClick={handleRefresh}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      )}

      {queuesError && !isStale && (
        <div className="alert alert-danger mb-3" role="alert">
          <strong className="d-block">Unable to load OPD queues</strong>
          <span className="small">{queuesError}</span>
        </div>
      )}

      {actionFeedback && (
        <div
          className={`alert alert-dismissible mb-3 ${
            actionFeedback.type === 'success'
              ? 'alert-info'
              : actionFeedback.type === 'conflict'
                ? 'alert-warning'
                : 'alert-danger'
          }`}
          role={actionFeedback.type === 'success' ? 'status' : 'alert'}
          aria-live="polite"
        >
          <div className="small fw-bold text-uppercase mb-0">
            Latest Queue Update
          </div>
          <span className="small fw-medium">{actionFeedback.message}</span>
          <button
            type="button"
            className="btn-close"
            aria-label="Dismiss queue update"
            onClick={() => dispatch(clearOpdFeedback())}
          />
        </div>
      )}

      {/* Queue selector cards */}
      {queuesStatus === 'loading' && queues.length === 0 ? (
        <div
          className="card border-0 shadow-sm p-4 mb-3 text-center"
          role="status"
        >
          <span className="small text-secondary">Loading OPD queues…</span>
        </div>
      ) : queues.length === 0 ? (
        <div className="card border-0 shadow-sm p-4 mb-3" role="status">
          <p className="fw-semibold text-dark mb-1">No OPD queues configured</p>
          <p className="small text-secondary mb-0">
            Ask your hospital administrator to create an OPD queue for{' '}
            {hospitalCode}.
          </p>
        </div>
      ) : (
        <div className="row g-3 mb-4">
          {queues.map((queue) => {
            const isSelected = queue.id === selectedQueueId
            return (
              <div key={queue.id} className="col-12 col-sm-6 col-lg-4">
                <button
                  type="button"
                  className={`card w-100 h-100 text-start shadow-sm p-3 btn ${
                    isSelected
                      ? 'border-2 border-primary bg-primary-subtle'
                      : 'border bg-white'
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectQueue(queue.id)}
                >
                  <div className="d-flex justify-content-between align-items-start gap-2 w-100 mb-2">
                    <div>
                      <span className="fw-bold text-dark d-block">
                        {queue.name}
                      </span>
                      <span className="small text-secondary">{queue.code}</span>
                    </div>
                    <span className="badge rounded-pill bg-warning-subtle text-warning-emphasis border border-warning-subtle">
                      {queue.waitingCount} Waiting
                    </span>
                  </div>
                  <div className="d-flex flex-wrap gap-3 small text-secondary w-100">
                    <span>
                      Latest Called:{' '}
                      <strong className="text-dark">
                        {queue.currentCalledDisplayNumber || 'None'}
                      </strong>
                    </span>
                    <span>
                      Active Calls:{' '}
                      <strong className="text-dark">
                        {queue.calledCount ?? 0}
                      </strong>
                    </span>
                    <span>
                      In Consult:{' '}
                      <strong className="text-dark">
                        {queue.inConsultationCount}
                      </strong>
                    </span>
                    {queue.temporarilyUnavailableCount > 0 && (
                      <span>
                        Unavailable:{' '}
                        <strong className="text-dark">
                          {queue.temporarilyUnavailableCount}
                        </strong>
                      </span>
                    )}
                  </div>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {selectedQueue && (
        <>
          {/* Staff actions bar: Call Next + Issue New Token */}
          <div className="card border-0 shadow-sm p-3 p-md-4 mb-4">
            <div className="d-flex flex-column flex-lg-row align-items-lg-center justify-content-between gap-3 pb-3 mb-3 border-bottom">
              <div>
                <h2 className="h6 fw-bold text-dark mb-0">
                  Active Queue: {selectedQueue.name} ({selectedQueue.code})
                </h2>
                <p className="small text-secondary mb-0">
                  {selectedQueue.waitingCount} waiting &middot;{' '}
                  <strong className="text-dark">
                    {selectedCalledCount}{' '}
                    {selectedCalledCount === 1 ? 'active call' : 'active calls'}
                  </strong>{' '}
                  &middot; Latest Called:{' '}
                  <strong className="text-dark">
                    {selectedQueue.currentCalledDisplayNumber || 'None'}
                  </strong>
                </p>
              </div>

              <button
                type="button"
                className="btn btn-primary fw-semibold px-4 flex-shrink-0"
                onClick={handleCallNext}
                disabled={
                  isCallingNext ||
                  isStale ||
                  !selectedQueue.isActive ||
                  selectedQueue.waitingCount === 0
                }
              >
                {isCallingNext ? 'Calling Next…' : 'Call Next Patient'}
              </button>
            </div>

            <form onSubmit={handleIssueSubmit} noValidate>
              <div className="row g-2 align-items-end">
                <div className="col-12 col-md-5">
                  <label
                    htmlFor="opd-patient-ref"
                    className="form-label small fw-semibold text-dark mb-1"
                  >
                    Patient Reference (anonymous)
                  </label>
                  <input
                    id="opd-patient-ref"
                    type="text"
                    className="form-control"
                    placeholder="e.g. PAT-2026-0142"
                    value={patientRef}
                    onChange={(event) => {
                      setPatientRef(event.target.value)
                      if (formError) {
                        setFormError('')
                      }
                    }}
                    autoComplete="off"
                    maxLength={64}
                  />
                </div>

                <div className="col-12 col-sm-6 col-md-3">
                  <label
                    htmlFor="opd-priority"
                    className="form-label small fw-semibold text-dark mb-1"
                  >
                    Priority
                  </label>
                  <select
                    id="opd-priority"
                    className="form-select"
                    value={priority}
                    onChange={(event) => setPriority(event.target.value)}
                  >
                    <option value="NORMAL">Normal</option>
                    <option value="URGENT">Urgent</option>
                    <option value="EMERGENCY">Emergency</option>
                  </select>
                </div>

                <div className="col-12 col-sm-6 col-md-auto">
                  <button
                    type="submit"
                    className="btn btn-success fw-semibold w-100 px-4"
                    disabled={isIssuing || isStale || !selectedQueue.isActive}
                  >
                    {isIssuing ? 'Issuing…' : 'Issue Token'}
                  </button>
                </div>
              </div>
              <p className="form-text small mb-0 mt-1">
                Use an anonymous intake ID only — never enter patient names,
                phone numbers, or diagnoses.
              </p>
              {formError && (
                <div
                  className="alert alert-warning mt-2 mb-0 py-2 px-3 small"
                  role="alert"
                >
                  {formError}
                </div>
              )}
            </form>

            {lastIssuedReceipt && (
              <div
                className="card bg-success-subtle border border-success-subtle mt-3"
                role="region"
                aria-label="Issued patient receipt"
              >
                <div className="card-body">
                  <div className="d-flex justify-content-between align-items-start gap-2 mb-2">
                    <div>
                      <p className="small fw-bold text-success-emphasis text-uppercase mb-0">
                        Issued Patient Receipt &mdash;{' '}
                        {lastIssuedReceipt.queueName}
                      </p>
                      <span className="badge rounded-pill bg-white text-dark border small mt-1">
                        {lastIssuedReceipt.priority}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Dismiss patient receipt card"
                      onClick={() => {
                        setReceiptCopyState('')
                        dispatch(clearIssuedReceipt())
                      }}
                    />
                  </div>

                  <div className="row g-2 mb-3">
                    <div className="col-12 col-sm-4">
                      <div className="bg-white border rounded-2 p-2 h-100">
                        <div className="small text-secondary">
                          Patient Ref{' '}
                          <span className="d-block">(internal desk reference)</span>
                        </div>
                        <div className="fw-semibold text-dark text-break">
                          {lastIssuedReceipt.patientReference || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="col-12 col-sm-3">
                      <div className="bg-white border rounded-2 p-2 h-100">
                        <div className="small text-secondary">
                          Queue Number{' '}
                          <span className="d-block">(called at the desk)</span>
                        </div>
                        <div className="h5 fw-bold text-dark mb-0">
                          {lastIssuedReceipt.displayNumber}
                        </div>
                      </div>
                    </div>
                    <div className="col-12 col-sm-5">
                      <div className="bg-white border border-success-subtle rounded-2 p-2 h-100">
                        <div className="small text-secondary">
                          Private Tracking Code{' '}
                          <span className="d-block">
                            (for patient online tracking)
                          </span>
                        </div>
                        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-1">
                          <code className="fw-bold fs-6 text-dark user-select-all text-break">
                            {lastIssuedReceipt.trackingCode}
                          </code>
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary fw-semibold"
                            onClick={handleCopyTrackingCode}
                          >
                            Copy private tracking code
                          </button>
                        </div>
                        <div
                          className="small mt-1"
                          role="status"
                          aria-live="polite"
                        >
                          {receiptCopyState === 'copied' && (
                            <span className="text-success fw-medium">
                              Private tracking code copied.
                            </span>
                          )}
                          {receiptCopyState === 'failed' && (
                            <span className="text-warning-emphasis">
                              Could not copy automatically — select the code
                              above and copy it manually.
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <p className="small text-dark mb-0">{RECEIPT_NOTICE}</p>
                </div>
              </div>
            )}
          </div>

          {/* Token table */}
          <div className="card border-0 shadow-sm">
            <div className="card-header bg-white py-3 d-flex flex-column flex-sm-row justify-content-between align-items-sm-center gap-2">
              <div>
                <h2 className="h6 fw-bold mb-0">
                  Today&apos;s Tokens ({tokens.length})
                </h2>
                <span className="small text-secondary">
                  Ordered by priority, arrival time, sequence
                </span>
              </div>
              <div
                className="btn-group btn-group-sm"
                role="group"
                aria-label="Filter tokens"
              >
                <button
                  type="button"
                  className={`btn ${
                    statusViewFilter === 'ALL'
                      ? 'btn-primary'
                      : 'btn-outline-secondary'
                  }`}
                  aria-pressed={statusViewFilter === 'ALL'}
                  onClick={() => setStatusViewFilter('ALL')}
                >
                  All ({tokens.length})
                </button>
                <button
                  type="button"
                  className={`btn ${
                    statusViewFilter === 'CALLED'
                      ? 'btn-primary'
                      : 'btn-outline-secondary'
                  }`}
                  aria-pressed={statusViewFilter === 'CALLED'}
                  onClick={() => setStatusViewFilter('CALLED')}
                >
                  Called Only ({activeCalledInList})
                </button>
              </div>
            </div>

            {tokensError && (
              <div className="alert alert-danger m-3 mb-0" role="alert">
                <span className="small">{tokensError}</span>
              </div>
            )}

            {tokensStatus === 'loading' && tokens.length === 0 ? (
              <div className="p-4 text-center small text-secondary" role="status">
                Loading queue tokens…
              </div>
            ) : tokens.length === 0 ? (
              <div className="p-4 text-center small text-secondary" role="status">
                No tokens issued for this queue today.
              </div>
            ) : visibleTokens.length === 0 ? (
              <div className="p-4 text-center small text-secondary" role="status">
                No active called tokens right now.
              </div>
            ) : (
              <>
                {/* 375px-friendly stacked mobile cards */}
                <div className="d-md-none p-2 d-flex flex-column gap-2">
                  {visibleTokens.map((token) => {
                    const priorityMeta = PRIORITY_META[token.priority] ?? {
                      label: token.priority,
                      badgeClass:
                        'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
                    }
                    const statusMeta = STATUS_META[token.status] ?? {
                      label: token.status,
                      badgeClass:
                        'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
                    }
                    const isBusy = updatingTokenId === token.id || isStale

                    return (
                      <article
                        key={token.id}
                        className="border rounded-3 p-3 bg-white"
                      >
                        <div className="d-flex align-items-start justify-content-between gap-2 mb-2">
                          <div>
                            <div className="h5 fw-bold text-dark mb-0">
                              {token.displayNumber}
                            </div>
                            <div className="small text-secondary text-break">
                              Patient Ref: {token.patientReference}
                            </div>
                          </div>
                          <div className="d-flex flex-column align-items-end gap-1 flex-shrink-0">
                            <span
                              className={`badge rounded-pill border ${statusMeta.badgeClass}`}
                            >
                              {statusMeta.label}
                            </span>
                            <span
                              className={`badge rounded-pill border ${priorityMeta.badgeClass}`}
                            >
                              {priorityMeta.label}
                            </span>
                          </div>
                        </div>

                        <div className="d-flex flex-wrap align-items-center gap-2 small text-secondary mb-2">
                          <span>
                            Code:{' '}
                            <code className="text-dark user-select-all">
                              {token.trackingCode}
                            </code>
                          </span>
                          {token.missedCallCount > 0 && (
                            <span className="badge rounded-pill bg-light text-dark border">
                              Missed &times;{token.missedCallCount}
                            </span>
                          )}
                        </div>

                        <div className="d-flex flex-wrap gap-2">
                          {renderTokenActions(token, isBusy, { fullWidth: true })}
                        </div>
                      </article>
                    )
                  })}
                </div>

                {/* Desktop table view */}
                <div className="table-responsive d-none d-md-block">
                  <table className="table table-hover align-middle mb-0">
                    <thead className="table-light small">
                      <tr>
                        <th scope="col">Queue Number</th>
                        <th scope="col">Private Tracking Code</th>
                        <th scope="col">Patient Ref</th>
                        <th scope="col">Priority</th>
                        <th scope="col">Status</th>
                        <th scope="col" className="text-end">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleTokens.map((token) => {
                        const priorityMeta = PRIORITY_META[token.priority] ?? {
                          label: token.priority,
                          badgeClass:
                            'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
                        }
                        const statusMeta = STATUS_META[token.status] ?? {
                          label: token.status,
                          badgeClass:
                            'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
                        }
                        const isBusy = updatingTokenId === token.id || isStale

                        return (
                          <tr key={token.id}>
                            <td className="fw-bold text-dark">
                              {token.displayNumber}
                            </td>
                            <td>
                              <code className="small text-dark">
                                {token.trackingCode}
                              </code>
                            </td>
                            <td className="small text-secondary">
                              {token.patientReference}
                            </td>
                            <td>
                              <span
                                className={`badge rounded-pill border ${priorityMeta.badgeClass}`}
                              >
                                {priorityMeta.label}
                              </span>
                            </td>
                            <td>
                              <div className="d-flex flex-wrap align-items-center gap-1">
                                <span
                                  className={`badge rounded-pill border ${statusMeta.badgeClass}`}
                                >
                                  {statusMeta.label}
                                </span>
                                {token.missedCallCount > 0 && (
                                  <span className="badge rounded-pill bg-light text-dark border">
                                    Missed &times;{token.missedCallCount}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="text-end">
                              <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                                {renderTokenActions(token, isBusy)}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </section>
  )
}

export default OpdQueuePanel
