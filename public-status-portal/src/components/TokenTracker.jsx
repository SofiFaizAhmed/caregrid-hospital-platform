import { useState } from 'react'

const PRIORITY_META = {
  ROUTINE: {
    label: 'Routine',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  },
  PRIORITY: {
    label: 'Priority',
    badgeClass: 'bg-info-subtle text-info-emphasis border-info-subtle',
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
  IN_CONSULTATION: {
    label: 'In Consultation',
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
  },
  COMPLETED: {
    label: 'Completed',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  },
}

const PREDICTION_LABELS = {
  MMC_MODEL: 'M/M/c Queue Model',
  ML_ENSEMBLE: 'ML Estimate',
  QUEUE_LIVE: 'Live Queue Feed',
}

function TokenTracker({ tokens = [] }) {
  const [tokenInput, setTokenInput] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [lookupResult, setLookupResult] = useState(null)

  function runTokenLookup(rawCode) {
    const normalizedCode = rawCode.trim().toUpperCase()

    if (!normalizedCode) {
      setLookupResult(null)
      setErrorMessage(
        'Please enter a token code (for example, OPD-104) before checking status.'
      )
      return
    }

    setErrorMessage('')
    const matchedToken = tokens.find(
      (token) => token.tokenCode.toUpperCase() === normalizedCode
    )

    if (!matchedToken) {
      setLookupResult({ found: false, query: normalizedCode })
      return
    }

    setLookupResult({ found: true, token: matchedToken })
  }

  function handleSubmit(event) {
    event.preventDefault()
    runTokenLookup(tokenInput)
  }

  function handleSampleClick(code) {
    setTokenInput(code)
    runTokenLookup(code)
  }

  function handleInputChange(event) {
    setTokenInput(event.target.value)
    if (errorMessage) {
      setErrorMessage('')
    }
  }

  const activeTokenCode = lookupResult?.found
    ? lookupResult.token.tokenCode
    : null

  return (
    <section className="mb-4" aria-labelledby="token-tracker-heading">
      <div className="card border-0 shadow-sm p-3 p-md-4">
        <div className="mb-3">
          <h2 id="token-tracker-heading" className="h5 fw-bold mb-1">
            Track Your OPD Token
          </h2>
          <p className="text-secondary small mb-0">
            Enter your anonymous token code to view queue position and estimated
            wait time. No personal details are displayed.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="row g-2 align-items-end">
            <div className="col-12 col-sm-8 col-md-6 col-lg-5">
              <label
                htmlFor="opd-token-input"
                className="form-label small fw-semibold text-dark mb-1"
              >
                OPD Token Code
              </label>
              <input
                id="opd-token-input"
                type="text"
                className="form-control"
                placeholder="e.g. OPD-104"
                value={tokenInput}
                onChange={handleInputChange}
                autoComplete="off"
                aria-invalid={Boolean(errorMessage)}
                aria-describedby={errorMessage ? 'token-input-error' : undefined}
              />
            </div>

            <div className="col-12 col-sm-4 col-md-auto">
              <button
                type="submit"
                className="btn btn-primary fw-semibold w-100 px-4"
              >
                Check Status
              </button>
            </div>
          </div>
        </form>

        {tokens.length > 0 && (
          <div className="d-flex flex-wrap align-items-center gap-2 mt-3">
            <span className="small text-secondary">Try sample tokens:</span>
            {tokens.map((token) => {
              const isSelected = activeTokenCode === token.tokenCode
              return (
                <button
                  key={token.tokenCode}
                  type="button"
                  className={`btn btn-sm rounded-pill ${
                    isSelected ? 'btn-primary' : 'btn-outline-secondary'
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => handleSampleClick(token.tokenCode)}
                >
                  {token.tokenCode}
                </button>
              )
            })}
          </div>
        )}

        {errorMessage && (
          <div
            id="token-input-error"
            className="alert alert-warning mt-3 mb-0 py-2 px-3 small"
            role="alert"
          >
            {errorMessage}
          </div>
        )}

        {lookupResult && !lookupResult.found && (
          <div
            className="alert alert-warning mt-3 mb-0"
            role="alert"
          >
            <p className="fw-semibold mb-1">
              Token <code>{lookupResult.query}</code> not found
            </p>
            <p className="small mb-0">
              Please double-check the code on your OPD slip or tap one of the
              sample tokens above.
            </p>
          </div>
        )}

        {lookupResult?.found && (
          <div className="mt-3" aria-live="polite">
            <TokenResultCard token={lookupResult.token} />
          </div>
        )}
      </div>
    </section>
  )
}

function TokenResultCard({ token }) {
  const priorityMeta = PRIORITY_META[token.priorityLevel] ?? {
    label: token.priorityLevel,
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  }
  const statusMeta = STATUS_META[token.status] ?? {
    label: token.status,
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
  }
  const predictionLabel =
    PREDICTION_LABELS[token.predictionSource] ?? 'ML Estimate'

  const formattedTime = new Date(token.lastUpdated).toLocaleTimeString(
    undefined,
    { hour: '2-digit', minute: '2-digit' }
  )

  return (
    <article
      className="card bg-light border border-primary-subtle"
      aria-label={`Queue status for token ${token.tokenCode}`}
    >
      <div className="card-body">
        <div className="d-flex flex-wrap align-items-start justify-content-between gap-2 mb-3">
          <div>
            <p className="text-secondary small mb-0">Token Code</p>
            <h3 className="h5 fw-bold text-dark mb-0">{token.tokenCode}</h3>
            <p className="text-secondary small mb-0">
              {token.hospitalName} &middot; {token.department}
            </p>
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

        <div className="row g-3">
          <div className="col-6 col-md-3">
            <p className="text-secondary small mb-0">Patients Ahead</p>
            <p className="fs-5 fw-bold text-dark mb-0">{token.patientsAhead}</p>
          </div>

          <div className="col-6 col-md-3">
            <p className="text-secondary small mb-0">Estimated Wait</p>
            <p className="fs-5 fw-bold text-dark mb-0">
              {token.estimatedWaitMins === 0
                ? 'Now'
                : `${token.estimatedWaitMins} mins`}
            </p>
          </div>

          <div className="col-6 col-md-3">
            <p className="text-secondary small mb-0">Prediction Source</p>
            <p className="small fw-semibold text-dark mb-0 mt-1">
              {predictionLabel}
            </p>
          </div>

          <div className="col-6 col-md-3">
            <p className="text-secondary small mb-0">Updated</p>
            <p className="small fw-semibold text-dark mb-0 mt-1">
              {formattedTime}
            </p>
          </div>
        </div>
      </div>
    </article>
  )
}

export default TokenTracker
