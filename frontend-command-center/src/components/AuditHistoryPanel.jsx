import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector, useStore } from 'react-redux'
import { ApiError, fetchHospitalAuditEvents } from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import { formatAuditMetadata } from '../utils/adminBedCapacity.js'
import {
  formatAuditActionLabel,
  formatAuditOutcomeLabel,
  formatRoleLabel,
  formatTargetTypeLabel,
} from '../utils/healthcareLabels.js'

function formatEventTime(isoString) {
  if (!isoString) {
    return '—'
  }
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) {
    return String(isoString)
  }
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })
}

function getOutcomeBadgeClass(outcome) {
  if (outcome === 'SUCCESS') {
    return 'bg-success-subtle text-success-emphasis border border-success-subtle'
  }
  if (outcome === 'DENIED') {
    return 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'
  }
  if (outcome === 'FAILED') {
    return 'bg-danger-subtle text-danger-emphasis border border-danger-subtle'
  }
  return 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle'
}

function AuditHistoryPanel({ hospitalCode }) {
  const store = useStore()
  const sessionId = useSelector((state) => state.auth.sessionId)

  const [events, setEvents] = useState([])
  const [status, setStatus] = useState('idle') // 'idle' | 'loading' | 'loaded' | 'error'
  const [errorMessage, setErrorMessage] = useState(null)

  const activeAbortRef = useRef(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      activeAbortRef.current?.abort()
    }
  }, [])

  const handleRefresh = useCallback(() => {
    if (!hospitalCode) {
      return
    }
    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = store.getState().auth.sessionId
    setStatus('loading')
    setErrorMessage(null)

    executeWithAuthRefresh(
      { getState: store.getState, dispatch: store.dispatch },
      (token) =>
        fetchHospitalAuditEvents({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
          return
        }
        setEvents(data.events)
        setStatus('loaded')
      })
      .catch((error) => {
        if (
          error?.name === 'AbortError' ||
          error?.name === 'StaleSessionError' ||
          !isMountedRef.current ||
          store.getState().auth.sessionId !== requestSessionId
        ) {
          return
        }
        setStatus('error')
        setErrorMessage(
          error instanceof ApiError
            ? error.message
            : 'Unable to load hospital audit history right now.'
        )
      })
  }, [hospitalCode, store])

  useEffect(() => {
    if (!hospitalCode) {
      return undefined
    }
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = store.getState().auth.sessionId

    executeWithAuthRefresh(
      { getState: store.getState, dispatch: store.dispatch },
      (token) =>
        fetchHospitalAuditEvents({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
          return
        }
        setEvents(data.events)
        setStatus('loaded')
      })
      .catch((error) => {
        if (
          error?.name === 'AbortError' ||
          error?.name === 'StaleSessionError' ||
          !isMountedRef.current ||
          store.getState().auth.sessionId !== requestSessionId
        ) {
          return
        }
        setStatus('error')
        setErrorMessage(
          error instanceof ApiError
            ? error.message
            : 'Unable to load hospital audit history right now.'
        )
      })

    return () => {
      controller.abort()
    }
  }, [hospitalCode, sessionId, store])

  const isLoading = status === 'loading' || (status === 'idle' && Boolean(hospitalCode))

  return (
    <section aria-labelledby="audit-history-heading">
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-2 mb-4">
        <div>
          <h1 id="audit-history-heading" className="h4 fw-bold text-dark mb-1">
            Audit Log — {hospitalCode}
          </h1>
          <p className="text-secondary small mb-0">
            Read-only history of operational and security events for this
            hospital (no personal patient details).
          </p>
        </div>

        <button
          type="button"
          className="btn btn-sm btn-outline-primary fw-semibold flex-shrink-0"
          onClick={handleRefresh}
          disabled={isLoading}
        >
          {isLoading ? 'Refreshing...' : 'Refresh Audit Log'}
        </button>
      </div>

      {status === 'error' && (
        <div
          className="alert alert-danger d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-4"
          role="alert"
        >
          <span className="small">{errorMessage}</span>
          <button
            type="button"
            className="btn btn-sm btn-danger fw-semibold flex-shrink-0"
            onClick={handleRefresh}
          >
            Retry
          </button>
        </div>
      )}

      {isLoading && events.length === 0 ? (
        <div className="card border-0 shadow-sm" role="status" aria-live="polite">
          <div className="card-body py-5 d-flex flex-column align-items-center text-center gap-2">
            <div className="spinner-border text-primary" aria-hidden="true" />
            <span className="small text-secondary">Loading audit events...</span>
          </div>
        </div>
      ) : events.length === 0 ? (
        <div className="card border-0 shadow-sm">
          <div className="card-body py-5 text-center">
            <h2 className="h6 fw-semibold text-dark mb-1">
              No audit events recorded yet
            </h2>
            <p className="text-secondary small mb-0">
              Actions such as bed additions, readiness checks, holds, and
              admissions for {hospitalCode} will appear here.
            </p>
          </div>
        </div>
      ) : (
        <div className="card border-0 shadow-sm overflow-hidden">
          <div className="table-responsive">
            <table className="table table-hover align-middle mb-0 small">
              <thead className="table-light">
                <tr>
                  <th scope="col">Timestamp</th>
                  <th scope="col">Action</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Role</th>
                  <th scope="col">Target</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td className="text-nowrap text-secondary">
                      {formatEventTime(event.createdAt)}
                    </td>
                    <td className="fw-semibold text-dark text-nowrap">
                      {formatAuditActionLabel(event.action)}
                    </td>
                    <td>
                      <span
                        className={`badge rounded-pill ${getOutcomeBadgeClass(
                          event.outcome
                        )}`}
                      >
                        {formatAuditOutcomeLabel(event.outcome)}
                      </span>
                    </td>
                    <td className="text-dark">
                      {event.actorUsername || 'System'}
                    </td>
                    <td className="text-secondary text-nowrap">
                      {formatRoleLabel(event.actorRole)}
                    </td>
                    <td className="text-secondary text-nowrap">
                      {formatTargetTypeLabel(event.targetType)}
                      {event.targetId ? ` · ${String(event.targetId).slice(0, 8)}` : ''}
                    </td>
                    <td className="text-secondary" style={{ minWidth: '14rem' }}>
                      {formatAuditMetadata(event.metadata)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}

export default AuditHistoryPanel
