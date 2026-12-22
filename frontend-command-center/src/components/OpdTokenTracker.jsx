import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { ApiError, fetchPublicTokenStatus } from '../services/api.js'
import {
  INITIAL_TOKEN_FEED_STATE,
  TOKEN_POLL_INTERVAL_MS,
  formatTokenTimestamp,
  getTokenPositionMessage,
  getTokenPriorityMeta,
  getTokenStatusMeta,
  isTerminalTokenStatus,
  normalizeTrackingCode,
  shouldPollTokenStatus,
  tokenFeedReducer,
} from '../utils/tokenTracker.js'

const DEMO_SAMPLE_CODE = 'CG-9Z3C-7M4K'

function OpdTokenTracker() {
  // Strictly in-memory React state — never stored in browser storage, Redux, or URLs.
  const [inputCode, setInputCode] = useState('')
  const [inputError, setInputError] = useState('')
  const [feed, dispatch] = useReducer(
    tokenFeedReducer,
    INITIAL_TOKEN_FEED_STATE
  )

  const requestSeqRef = useRef(0)
  const activeControllerRef = useRef(null)
  const activeCodeRef = useRef('')

  useEffect(() => {
    activeCodeRef.current = feed.activeCode
  }, [feed.activeCode])

  const abortActiveRequest = useCallback(() => {
    if (activeControllerRef.current) {
      activeControllerRef.current.abort()
      activeControllerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      abortActiveRequest()
    }
  }, [abortActiveRequest])

  const runLookup = useCallback(
    async (rawCode, { isBackground = false } = {}) => {
      const normalized = normalizeTrackingCode(rawCode)
      if (!normalized) {
        abortActiveRequest()
        activeCodeRef.current = ''
        requestSeqRef.current += 1
        dispatch({ type: 'CLEAR' })
        setInputError('Enter an OPD tracking code before checking status.')
        return
      }

      abortActiveRequest()
      const controller = new AbortController()
      activeControllerRef.current = controller
      const requestId = ++requestSeqRef.current

      setInputError('')
      activeCodeRef.current = normalized
      dispatch({
        type: 'LOOKUP_START',
        requestId,
        trackingCode: normalized,
        isBackground,
      })

      try {
        const payload = await fetchPublicTokenStatus(normalized, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) {
          return
        }
        dispatch({
          type: 'LOOKUP_SUCCESS',
          requestId,
          trackingCode: normalized,
          payload,
          checkedAt: new Date().toISOString(),
        })
      } catch (error) {
        if (error?.name === 'AbortError' || controller.signal.aborted) {
          return
        }
        const errorType =
          error instanceof ApiError ? error.type : 'network'
        const errorMessage =
          errorType === 'not_found'
            ? 'Tracking code not found. Please check your receipt or ask the reception desk.'
            : error instanceof Error
              ? error.message
              : 'Live token lookup is currently unavailable. Please check with the hospital reception desk.'
        dispatch({
          type: 'LOOKUP_FAILURE',
          requestId,
          trackingCode: normalized,
          errorType,
          errorMessage,
        })
      } finally {
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null
        }
      }
    },
    [abortActiveRequest]
  )

  const canPoll = Boolean(
    feed.activeCode &&
      feed.token &&
      shouldPollTokenStatus(feed.token.status) &&
      feed.status !== 'not_found' &&
      feed.status !== 'unavailable'
  )

  useEffect(() => {
    if (!canPoll) {
      return undefined
    }

    let intervalId = null

    function startPolling() {
      if (intervalId !== null || document.hidden) {
        return
      }
      intervalId = window.setInterval(() => {
        if (activeCodeRef.current) {
          runLookup(activeCodeRef.current, { isBackground: true })
        }
      }, TOKEN_POLL_INTERVAL_MS)
    }

    function stopPolling() {
      if (intervalId !== null) {
        window.clearInterval(intervalId)
        intervalId = null
      }
    }

    function handleVisibilityChange() {
      if (document.hidden) {
        stopPolling()
      } else if (activeCodeRef.current) {
        runLookup(activeCodeRef.current, { isBackground: true })
        startPolling()
      }
    }

    startPolling()
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [canPoll, feed.activeCode, runLookup])

  function handleSubmit(event) {
    event.preventDefault()
    const normalized = normalizeTrackingCode(inputCode)
    setInputCode(normalized)
    runLookup(normalized, {
      isBackground: normalized === activeCodeRef.current && feed.hasLiveToken,
    })
  }

  function handleClear() {
    abortActiveRequest()
    activeCodeRef.current = ''
    requestSeqRef.current += 1
    setInputCode('')
    setInputError('')
    dispatch({ type: 'CLEAR' })
  }

  function handleDemoFill() {
    setInputCode(DEMO_SAMPLE_CODE)
    setInputError('')
    runLookup(DEMO_SAMPLE_CODE, {
      isBackground:
        DEMO_SAMPLE_CODE === activeCodeRef.current && feed.hasLiveToken,
    })
  }

  const isLoading = feed.status === 'loading'
  const isStale = feed.status === 'stale'
  const isTerminal = feed.token
    ? isTerminalTokenStatus(feed.token.status)
    : false
  const formattedLastChecked = formatTokenTimestamp(feed.lastCheckedAt)
  const statusMeta = feed.token ? getTokenStatusMeta(feed.token.status) : null
  const priorityMeta = feed.token
    ? getTokenPriorityMeta(feed.token.priority)
    : null
  const showClear = Boolean(inputCode || feed.activeCode)

  const liveBadgeLabel = isStale
    ? 'Stale Data'
    : feed.status === 'rate_limited'
      ? 'Rate Limited'
      : isTerminal
        ? 'Live • Visit Closed'
        : canPoll
          ? 'Live • Auto-refreshing every 15s'
          : 'Live'

  const liveBadgeClass =
    isStale || feed.status === 'rate_limited'
      ? 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'
      : isTerminal
        ? 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle'
        : 'bg-success-subtle text-success-emphasis border border-success-subtle'

  return (
    <section className="mb-4" aria-labelledby="opd-tracker-heading">
      <div className="card border-0 shadow-sm p-3 p-md-4">
        <div className="mb-3">
          <h2 id="opd-tracker-heading" className="h5 fw-bold text-dark mb-1">
            Track Your OPD Token
          </h2>
          <p className="text-secondary small mb-0">
            Enter your receipt tracking code for live queue status. Codes stay
            in browser memory only and no personal details are displayed.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="row g-2 align-items-end">
            <div className="col-12 col-sm-8 col-md-6 col-lg-5">
              <label
                htmlFor="opd-tracking-code-input"
                className="form-label small fw-semibold text-dark mb-1"
              >
                OPD Tracking Code
              </label>
              <input
                id="opd-tracking-code-input"
                type="text"
                className="form-control"
                placeholder="e.g., CG-9Z3C-7M4K"
                autoComplete="off"
                spellCheck="false"
                value={inputCode}
                onChange={(event) => {
                  setInputCode(event.target.value)
                  if (inputError) {
                    setInputError('')
                  }
                }}
                aria-invalid={Boolean(inputError)}
              />
            </div>

            <div className="col-12 col-sm-4 col-md-auto d-flex gap-2">
              <button
                type="submit"
                className="btn btn-primary fw-semibold flex-grow-1 flex-md-grow-0 px-4"
                disabled={isLoading}
              >
                {isLoading ? 'Checking...' : 'Track Token'}
              </button>
              {showClear && (
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  onClick={handleClear}
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </form>

        <div className="d-flex flex-wrap align-items-center gap-2 mt-3">
          <span className="small text-secondary fw-semibold">
            Fictional Demo Hint:
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary rounded-pill"
            onClick={handleDemoFill}
          >
            {DEMO_SAMPLE_CODE}
          </button>
          <span className="small text-secondary">
            (fictional simulation data)
          </span>
        </div>

        {inputError && (
          <div className="alert alert-warning mt-3 mb-0 py-2 px-3 small" role="alert">
            {inputError}
          </div>
        )}

        {isLoading && (
          <div
            className="card bg-light border mt-3 p-3 d-flex flex-row align-items-center gap-3"
            role="status"
            aria-live="polite"
          >
            <div
              className="spinner-border spinner-border-sm text-primary flex-shrink-0"
              aria-hidden="true"
            />
            <span className="small text-secondary">
              Checking live status for <strong>{feed.activeCode}</strong>…
            </span>
          </div>
        )}

        {feed.status === 'not_found' && (
          <div className="alert alert-warning mt-3 mb-0 small" role="alert">
            <strong className="d-block">Tracking code not found</strong>
            <span>{feed.errorMessage}</span>
          </div>
        )}

        {feed.status === 'unavailable' && (
          <div className="alert alert-danger mt-3 mb-0 small" role="alert">
            <strong className="d-block">Live token lookup unavailable</strong>
            <span className="d-block mb-2">{feed.errorMessage}</span>
            <button
              type="button"
              className="btn btn-sm btn-danger fw-semibold"
              onClick={() => runLookup(feed.activeCode)}
            >
              Retry
            </button>
          </div>
        )}

        {feed.status === 'rate_limited' && !feed.token && (
          <div className="alert alert-warning mt-3 mb-0 small" role="alert">
            <strong className="d-block">Too many lookup requests</strong>
            <span>{feed.errorMessage}</span>
          </div>
        )}

        {feed.token && (
          <div className="mt-3" aria-live="polite">
            {(isStale || feed.status === 'rate_limited') && (
              <div
                className="alert alert-warning d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-3 small"
                role="alert"
              >
                <div>
                  <strong className="d-block">
                    {feed.status === 'rate_limited'
                      ? 'Rate limited — showing last known status'
                      : 'Stale Data — Unable to reach server'}
                  </strong>
                  <span>
                    {feed.errorMessage}
                    {formattedLastChecked
                      ? ` (Last checked: ${formattedLastChecked})`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-warning fw-semibold flex-shrink-0"
                  onClick={() =>
                    runLookup(feed.activeCode, { isBackground: true })
                  }
                  disabled={feed.isRefreshing}
                >
                  {feed.isRefreshing ? 'Retrying...' : 'Retry Now'}
                </button>
              </div>
            )}

            <article
              className={`card bg-light border ${
                isStale || feed.status === 'rate_limited'
                  ? 'border-warning-subtle'
                  : 'border-primary-subtle'
              }`}
              aria-label={`Queue status for token ${feed.token.displayNumber}`}
            >
              <div className="card-body d-flex flex-column gap-3">
                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pb-2 border-bottom">
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <span className={`badge rounded-pill ${liveBadgeClass}`}>
                      {liveBadgeLabel}
                    </span>
                    {formattedLastChecked && (
                      <span className="small text-secondary">
                        Last checked (API):{' '}
                        <strong className="text-dark">
                          {formattedLastChecked}
                        </strong>
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary fw-semibold"
                    onClick={() =>
                      runLookup(feed.activeCode, { isBackground: true })
                    }
                    disabled={feed.isRefreshing}
                  >
                    {feed.isRefreshing ? 'Refreshing...' : 'Refresh'}
                  </button>
                </div>

                <div className="d-flex flex-wrap align-items-start justify-content-between gap-2">
                  <div>
                    <p className="text-secondary small mb-0">Token Number</p>
                    <h3 className="h4 fw-bold text-dark mb-1">
                      {feed.token.displayNumber}
                    </h3>
                    <p className="text-secondary small mb-0">
                      {feed.token.hospitalName} &middot; {feed.token.department}
                    </p>
                    {feed.token.serviceDate && (
                      <p className="text-secondary small mb-0">
                        Service date:{' '}
                        <strong className="text-dark">
                          {feed.token.serviceDate}
                        </strong>
                      </p>
                    )}
                  </div>

                  <div className="d-flex flex-wrap gap-2">
                    <span
                      className={`badge rounded-pill ${priorityMeta.badgeClass}`}
                    >
                      {priorityMeta.label}
                    </span>
                    <span
                      className={`badge rounded-pill ${statusMeta.badgeClass}`}
                    >
                      {statusMeta.label}
                    </span>
                  </div>
                </div>

                <div className="bg-white border rounded-2 p-3">
                  <p className="text-secondary small mb-1">Queue Status</p>
                  <p className="fs-6 fw-bold text-dark mb-0">
                    {getTokenPositionMessage(feed.token)}
                  </p>
                </div>

                {feed.token.notice && (
                  <p className="text-secondary small mb-0">
                    {feed.token.notice}
                  </p>
                )}
              </div>
            </article>
          </div>
        )}
      </div>
    </section>
  )
}

export default OpdTokenTracker
