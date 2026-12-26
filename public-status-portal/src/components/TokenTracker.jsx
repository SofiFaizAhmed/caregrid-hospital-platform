import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPublicTokenStatus, TokenApiError } from '../services/api.js'
import {
  TRACKING_CODE_FORMAT_ERROR,
  canShowActiveInstructions,
  getPositionMessage,
  getServiceDateState,
  isTerminalStatus,
  shouldInvalidateOnInputChange,
  shouldPollToken,
  validateTrackingCode,
} from '../utils/tokenTrackerRules.js'

const POLL_INTERVAL_MS = 15_000

const DEMO_TRACKING_CODES = [
  'CG-9Z3C-7M4K',
  'CG-8D5F-2J7Q',
  'CG-3R8N-5V6T',
  'CG-6W2Y-4B9H',
]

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
  IN_CONSULTATION: {
    label: 'In Consultation',
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
  },
  TEMPORARILY_UNAVAILABLE: {
    label: 'Temporarily Unavailable',
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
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

function formatLocalTime(isoTimestamp) {
  if (!isoTimestamp) {
    return 'Unavailable'
  }
  return new Date(isoTimestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function TokenTracker() {
  const [tokenInput, setTokenInput] = useState('')
  const [inputError, setInputError] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [token, setToken] = useState(null)
  const [lastLiveAt, setLastLiveAt] = useState(null)
  const [connectionState, setConnectionState] = useState('idle')
  const [errorInfo, setErrorInfo] = useState(null)
  const [isRefreshing, setIsRefreshing] = useState(false)

  const inFlightControllerRef = useRef(null)
  const hasLiveTokenRef = useRef(false)
  const activeQueryRef = useRef('')

  useEffect(() => {
    hasLiveTokenRef.current = Boolean(token)
  }, [token])

  useEffect(() => {
    activeQueryRef.current = activeQuery
  }, [activeQuery])

  const abortInFlight = useCallback(() => {
    if (inFlightControllerRef.current) {
      inFlightControllerRef.current.abort()
      inFlightControllerRef.current = null
    }
  }, [])

  const fetchToken = useCallback(
    async (code, { isBackground = false } = {}) => {
      abortInFlight()
      const controller = new AbortController()
      inFlightControllerRef.current = controller

      if (isBackground) {
        setIsRefreshing(true)
      } else {
        setConnectionState('loading')
        setErrorInfo(null)
      }

      try {
        const data = await fetchPublicTokenStatus(code, controller.signal)
        if (controller.signal.aborted || activeQueryRef.current !== code) {
          return
        }

        setToken(data)
        hasLiveTokenRef.current = true
        setLastLiveAt(new Date().toISOString())
        setConnectionState('live')
        setErrorInfo(null)
      } catch (error) {
        if (
          error?.name === 'AbortError' ||
          controller.signal.aborted ||
          activeQueryRef.current !== code
        ) {
          return
        }

        const errorCode =
          error instanceof TokenApiError ? error.code : 'network'
        const message =
          error instanceof Error
            ? error.message
            : 'Live token lookup is currently unavailable. Please check with the hospital reception desk.'

        if (errorCode === 'not_found' || errorCode === 'invalid_format') {
          setToken(null)
          hasLiveTokenRef.current = false
          setLastLiveAt(null)
          setConnectionState('error')
          setErrorInfo({ code: errorCode, message })
          return
        }

        if (hasLiveTokenRef.current) {
          setConnectionState('stale')
          setErrorInfo({ code: errorCode, message })
          return
        }

        setConnectionState('error')
        setErrorInfo({ code: errorCode, message })
      } finally {
        if (inFlightControllerRef.current === controller) {
          inFlightControllerRef.current = null
        }
        if (!controller.signal.aborted) {
          setIsRefreshing(false)
        }
      }
    },
    [abortInFlight]
  )

  useEffect(() => {
    return () => {
      abortInFlight()
    }
  }, [abortInFlight])

  const shouldPoll = shouldPollToken(token, {
    activeQuery,
    connectionState,
  })

  useEffect(() => {
    if (!shouldPoll) {
      return undefined
    }

    let intervalId = null

    function startInterval() {
      if (intervalId !== null || document.hidden) {
        return
      }
      intervalId = window.setInterval(() => {
        fetchToken(activeQuery, { isBackground: true })
      }, POLL_INTERVAL_MS)
    }

    function stopInterval() {
      if (intervalId !== null) {
        window.clearInterval(intervalId)
        intervalId = null
      }
    }

    function handleVisibilityChange() {
      if (document.hidden) {
        stopInterval()
      } else {
        fetchToken(activeQuery, { isBackground: true })
        startInterval()
      }
    }

    startInterval()
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      stopInterval()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [shouldPoll, activeQuery, fetchToken])

  function startLookup(rawCode) {
    const check = validateTrackingCode(rawCode)

    if (!check.valid) {
      abortInFlight()
      activeQueryRef.current = ''
      hasLiveTokenRef.current = false
      setActiveQuery('')
      setToken(null)
      setLastLiveAt(null)
      setConnectionState('idle')
      setErrorInfo(null)
      setIsRefreshing(false)
      setInputError(check.error || TRACKING_CODE_FORMAT_ERROR)
      return
    }

    const normalizedCode = check.normalizedCode
    const isSameQuery = normalizedCode === activeQueryRef.current
    setInputError('')
    setTokenInput(normalizedCode)
    activeQueryRef.current = normalizedCode
    setActiveQuery(normalizedCode)

    if (!isSameQuery) {
      setToken(null)
      hasLiveTokenRef.current = false
      setLastLiveAt(null)
    }

    fetchToken(normalizedCode, { isBackground: isSameQuery && hasLiveTokenRef.current })
  }

  function handleSubmit(event) {
    event.preventDefault()
    startLookup(tokenInput)
  }

  function handleSampleClick(code) {
    startLookup(code)
  }

  function handleInputChange(event) {
    const nextValue = event.target.value
    setTokenInput(nextValue)
    if (inputError) {
      setInputError('')
    }
    if (
      shouldInvalidateOnInputChange(activeQueryRef.current, nextValue) ||
      (!activeQueryRef.current && (token || errorInfo))
    ) {
      abortInFlight()
      activeQueryRef.current = ''
      hasLiveTokenRef.current = false
      setActiveQuery('')
      setToken(null)
      setLastLiveAt(null)
      setConnectionState('idle')
      setErrorInfo(null)
      setIsRefreshing(false)
    }
  }

  function handleClear() {
    abortInFlight()
    activeQueryRef.current = ''
    hasLiveTokenRef.current = false
    setTokenInput('')
    setInputError('')
    setActiveQuery('')
    setToken(null)
    setLastLiveAt(null)
    setConnectionState('idle')
    setErrorInfo(null)
    setIsRefreshing(false)
  }

  function handleManualRefresh() {
    if (!activeQuery) {
      return
    }
    fetchToken(activeQuery, { isBackground: Boolean(token) })
  }

  const isLoading = connectionState === 'loading'
  const isStale = connectionState === 'stale'
  const showClear = Boolean(tokenInput || activeQuery)

  return (
    <section className="mb-4" aria-labelledby="token-tracker-heading">
      <div className="card border-0 shadow-sm p-3 p-md-4">
        <div className="mb-3">
          <h2 id="token-tracker-heading" className="h5 fw-bold mb-1">
            Track Your OPD Token
          </h2>
          <p className="text-secondary small mb-0">
            Enter your private receipt tracking code to view live queue status.
            No personal details are displayed.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="row g-2 align-items-end">
            <div className="col-12 col-sm-8 col-md-6 col-lg-5">
              <label
                htmlFor="opd-token-input"
                className="form-label small fw-semibold text-dark mb-1"
              >
                OPD Tracking Code
              </label>
              <input
                id="opd-token-input"
                type="text"
                className="form-control"
                placeholder="e.g. CG-9Z3C-7M4K"
                value={tokenInput}
                onChange={handleInputChange}
                autoComplete="off"
                aria-invalid={Boolean(inputError)}
                aria-describedby={
                  inputError ? 'token-input-error token-input-help' : 'token-input-help'
                }
              />
              <div id="token-input-help" className="form-text small mb-0">
                Use the private code on your receipt, formatted CG-XXXX-XXXX.
              </div>
            </div>

            <div className="col-12 col-sm-4 col-md-auto d-flex gap-2">
              <button
                type="submit"
                className="btn btn-primary fw-semibold flex-grow-1 flex-md-grow-0 px-4"
                disabled={isLoading}
              >
                {isLoading ? 'Checking…' : 'Check Status'}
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
            Sample Demo Tracking Codes:
          </span>
          {DEMO_TRACKING_CODES.map((code) => {
            const isSelected = activeQuery === code && Boolean(token)
            return (
              <button
                key={code}
                type="button"
                className={`btn btn-sm rounded-pill ${
                  isSelected ? 'btn-primary' : 'btn-outline-secondary'
                }`}
                aria-pressed={isSelected}
                onClick={() => handleSampleClick(code)}
              >
                {code}
              </button>
            )
          })}
        </div>

        {inputError && (
          <div
            id="token-input-error"
            className="alert alert-warning mt-3 mb-0 py-2 px-3 small"
            role="alert"
          >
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
              Fetching live status for <strong>{activeQuery}</strong>…
            </span>
          </div>
        )}

        {connectionState === 'error' && errorInfo && (
          <div className="alert alert-warning mt-3 mb-0" role="alert">
            <p className="fw-semibold mb-1">
              {errorInfo.code === 'not_found'
                ? 'Tracking code not found'
                : errorInfo.code === 'invalid_format'
                  ? 'Invalid tracking code format'
                  : errorInfo.code === 'rate_limited'
                    ? 'Lookup temporarily rate-limited'
                    : 'Live token lookup unavailable'}
            </p>
            <p className="small mb-2">{errorInfo.message}</p>
            {errorInfo.code !== 'not_found' &&
              errorInfo.code !== 'invalid_format' && (
                <button
                  type="button"
                  className="btn btn-sm btn-warning fw-semibold"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                >
                  {isRefreshing ? 'Retrying…' : 'Retry Now'}
                </button>
              )}
          </div>
        )}

        {token && (
          <div className="mt-3" aria-live="polite">
            {isStale && (
              <div
                className="alert alert-warning d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-3"
                role="alert"
              >
                <div className="small">
                  <strong className="d-block">
                    Stale Data — Unable to reach server (last live update:{' '}
                    {formatLocalTime(lastLiveAt)})
                  </strong>
                  <span>
                    {errorInfo?.code === 'rate_limited'
                      ? errorInfo.message
                      : 'Showing your last confirmed queue status while retrying automatically.'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-warning fw-semibold flex-shrink-0"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                >
                  {isRefreshing ? 'Retrying…' : 'Retry Now'}
                </button>
              </div>
            )}

            <TokenResultCard
              token={token}
              lastLiveAt={lastLiveAt}
              connectionState={connectionState}
              isStale={isStale}
              isRefreshing={isRefreshing}
              onRefresh={handleManualRefresh}
            />
          </div>
        )}
      </div>
    </section>
  )
}

function TokenResultCard({
  token,
  lastLiveAt,
  connectionState,
  isStale,
  isRefreshing,
  onRefresh,
}) {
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

  const serviceDateState = getServiceDateState(token.serviceDate)
  const isPreviousDay = serviceDateState === 'previous_day'
  const isDateUnverified = serviceDateState === 'unverified'
  const isTerminal = isTerminalStatus(token.status)
  const allowActiveInstructions = canShowActiveInstructions(token, {
    connectionState,
  })
  const isActivePolling = shouldPollToken(token, {
    activeQuery: token.trackingCode,
    connectionState,
  })
  const positionText = getPositionMessage(token, { connectionState })

  const liveBadgeText = isPreviousDay
    ? 'Previous-Day Token'
    : isDateUnverified
      ? 'Service Date Unverified'
      : isStale
        ? 'Stale Data'
        : isTerminal
          ? 'Live • Visit Closed'
          : isActivePolling
            ? 'Live • Auto-refreshing every 15s'
            : 'Live • Check reception'

  const liveBadgeClass =
    isPreviousDay || isDateUnverified || isStale
      ? 'bg-warning-subtle text-warning-emphasis border-warning-subtle'
      : isTerminal
        ? 'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle'
        : 'bg-success-subtle text-success-emphasis border-success-subtle'

  return (
    <article
      className={`card bg-light border ${
        isPreviousDay || isDateUnverified || isStale
          ? 'border-warning-subtle'
          : 'border-primary-subtle'
      }`}
      aria-label={`Queue status for token ${token.displayNumber}`}
    >
      <div className="card-body d-flex flex-column gap-3">
        {isPreviousDay && (
          <div className="alert alert-warning mb-0 py-2 px-3 small" role="status">
            <strong className="d-block">Previous-Day Token</strong>
            <span>
              This token is from <strong>{token.serviceDate}</strong> (an
              earlier UTC service day). Current queue position and live
              auto-refresh are disabled — check with the hospital OPD desk for
              today&rsquo;s visit.
            </span>
          </div>
        )}

        {isDateUnverified && (
          <div className="alert alert-warning mb-0 py-2 px-3 small" role="status">
            <strong className="d-block">Service Date Unverified</strong>
            <span>
              This token response did not include a valid current UTC service
              date. Live call instructions and auto-refresh are paused — confirm
              your status with the hospital OPD desk.
            </span>
          </div>
        )}

        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pb-2 border-bottom">
          <div className="d-flex flex-wrap align-items-center gap-2">
            <span className={`badge rounded-pill border ${liveBadgeClass}`}>
              {liveBadgeText}
            </span>
            <span className="small text-secondary">
              Last checked:{' '}
              <strong className="text-dark">
                {formatLocalTime(lastLiveAt)}
              </strong>
            </span>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-outline-primary fw-semibold"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            {isRefreshing ? 'Refreshing…' : 'Refresh Now'}
          </button>
        </div>

        <div className="d-flex flex-wrap align-items-start justify-content-between gap-2">
          <div>
            <p className="text-secondary small mb-0">Display Token</p>
            <h3 className="h4 fw-bold text-dark mb-1">
              {token.displayNumber}
            </h3>
            <p className="text-secondary small mb-0">
              Tracking code: <code>{token.trackingCode}</code>
            </p>
            <p className="text-secondary small mb-0">
              {token.hospitalName} &middot; {token.department}
            </p>
            {token.serviceDate && (
              <p className="text-secondary small mb-0">
                Service date:{' '}
                <strong className="text-dark">{token.serviceDate}</strong>
              </p>
            )}
          </div>

          <div className="d-flex flex-wrap gap-2">
            <span
              className={`badge rounded-pill border ${priorityMeta.badgeClass}`}
            >
              {priorityMeta.label}
            </span>
            <span
              className={`badge rounded-pill border ${statusMeta.badgeClass}`}
            >
              {statusMeta.label}
            </span>
          </div>
        </div>

        <div className="bg-white border rounded-2 p-3">
          <p className="text-secondary small mb-1">Queue Position</p>
          <p className="fs-6 fw-bold text-dark mb-0">{positionText}</p>
        </div>

        {allowActiveInstructions && token.notice && (
          <p className="text-secondary small mb-0">{token.notice}</p>
        )}
      </div>
    </article>
  )
}

export default TokenTracker
