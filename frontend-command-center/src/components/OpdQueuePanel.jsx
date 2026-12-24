import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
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
    isIssuing,
    isCallingNext,
    updatingTokenId,
    lastIssuedReceipt,
    actionFeedback,
    lastUpdated,
  } = useSelector((state) => state.opd)

  const [patientRef, setPatientRef] = useState('')
  const [priority, setPriority] = useState('NORMAL')
  const [formError, setFormError] = useState('')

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
  const isRefreshing =
    queuesStatus === 'loading' || tokensStatus === 'loading'
  const formattedUpdated = lastUpdated
    ? new Date(lastUpdated).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null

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

  async function handleIssueSubmit(event) {
    event.preventDefault()
    if (!selectedQueueId) {
      setFormError('Select an OPD queue before issuing a token.')
      return
    }

    const cleanedRef = patientRef.trim()
    if (!cleanedRef) {
      setFormError('Enter an anonymous patient reference before issuing a token.')
      return
    }

    setFormError('')
    const result = await dispatch(
      issueTokenThunk({
        queueId: selectedQueueId,
        patientReference: cleanedRef,
        priority,
      })
    )
    if (issueTokenThunk.fulfilled.match(result)) {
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
          {formattedUpdated && (
            <span className="small text-secondary">
              Updated: <strong className="text-dark">{formattedUpdated}</strong>
            </span>
          )}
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

      {queuesError && (
        <div className="alert alert-danger mb-3" role="alert">
          <strong className="d-block">Unable to load OPD queues</strong>
          <span className="small">{queuesError}</span>
        </div>
      )}

      {actionFeedback && (
        <div
          className={`alert alert-dismissible mb-3 ${
            actionFeedback.type === 'success'
              ? 'alert-success'
              : actionFeedback.type === 'conflict'
                ? 'alert-warning'
                : 'alert-danger'
          }`}
          role={actionFeedback.type === 'success' ? 'status' : 'alert'}
          aria-live="polite"
        >
          <span className="small fw-semibold">{actionFeedback.message}</span>
          <button
            type="button"
            className="btn-close"
            aria-label="Dismiss notification"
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
                  onClick={() => dispatch(selectQueue(queue.id))}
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
                      Called:{' '}
                      <strong className="text-dark">
                        {queue.currentCalledDisplayNumber || 'None'}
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
                  {selectedQueue.waitingCount} waiting &middot; Now calling:{' '}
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
                    disabled={isIssuing || !selectedQueue.isActive}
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
                role="status"
                aria-live="polite"
              >
                <div className="card-body">
                  <div className="d-flex justify-content-between align-items-start gap-2 mb-2">
                    <div>
                      <p className="small fw-semibold text-success-emphasis mb-0">
                        Patient Receipt Card &mdash;{' '}
                        {lastIssuedReceipt.queueName}
                      </p>
                      <h3 className="h4 fw-bold text-dark mb-0">
                        {lastIssuedReceipt.displayNumber}{' '}
                        <span className="badge rounded-pill bg-white text-dark border small fs-6 align-middle">
                          {lastIssuedReceipt.priority}
                        </span>
                      </h3>
                    </div>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Dismiss patient receipt card"
                      onClick={() => dispatch(clearIssuedReceipt())}
                    />
                  </div>
                  <p className="small mb-2">
                    Private Tracking Code:{' '}
                    <code className="fw-bold fs-6 bg-white px-2 py-1 rounded border text-dark">
                      {lastIssuedReceipt.trackingCode}
                    </code>
                  </p>
                  <p className="small text-dark mb-0">{RECEIPT_NOTICE}</p>
                </div>
              </div>
            )}
          </div>

          {/* Token table */}
          <div className="card border-0 shadow-sm">
            <div className="card-header bg-white py-3 d-flex justify-content-between align-items-center">
              <h2 className="h6 fw-bold mb-0">
                Today&apos;s Tokens ({tokens.length})
              </h2>
              <span className="small text-secondary">
                Ordered by priority, arrival time, sequence
              </span>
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
            ) : (
              <div className="table-responsive">
                <table className="table table-hover align-middle mb-0">
                  <thead className="table-light small">
                    <tr>
                      <th scope="col">Token</th>
                      <th scope="col">Tracking Code</th>
                      <th scope="col">Patient Ref</th>
                      <th scope="col">Priority</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="text-end">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((token) => {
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
                      const isBusy = updatingTokenId === token.id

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
                              {token.status === 'WAITING' && (
                                <>
                                  {token.priority !== 'EMERGENCY' && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-outline-danger"
                                      disabled={isBusy}
                                      onClick={() =>
                                        handleTokenUpdate(token.id, {
                                          priority: 'EMERGENCY',
                                        })
                                      }
                                    >
                                      Escalate to Emergency
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'CANCELLED',
                                      })
                                    }
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}

                              {token.status === 'CALLED' && (
                                <>
                                  {canRunConsultation && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-success"
                                      disabled={isBusy}
                                      onClick={() =>
                                        handleTokenUpdate(token.id, {
                                          status: 'IN_CONSULTATION',
                                        })
                                      }
                                    >
                                      Start Consultation
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-warning"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'TEMPORARILY_UNAVAILABLE',
                                      })
                                    }
                                  >
                                    Mark Unavailable
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-primary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'WAITING',
                                      })
                                    }
                                  >
                                    Re-queue
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'CANCELLED',
                                      })
                                    }
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}

                              {token.status === 'TEMPORARILY_UNAVAILABLE' && (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-primary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'WAITING',
                                      })
                                    }
                                  >
                                    Re-queue
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'CALLED',
                                      })
                                    }
                                  >
                                    Recall
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'CANCELLED',
                                      })
                                    }
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}

                              {token.status === 'IN_CONSULTATION' &&
                                (canRunConsultation ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-success"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleTokenUpdate(token.id, {
                                        status: 'COMPLETED',
                                      })
                                    }
                                  >
                                    Complete Visit
                                  </button>
                                ) : (
                                  <span className="small text-secondary">
                                    Doctor action
                                  </span>
                                ))}

                              {(token.status === 'COMPLETED' ||
                                token.status === 'CANCELLED') && (
                                <span className="small text-secondary">
                                  &mdash;
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}

export default OpdQueuePanel
