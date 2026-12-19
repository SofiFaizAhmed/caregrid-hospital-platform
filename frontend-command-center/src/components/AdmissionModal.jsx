import { useEffect, useRef, useState } from 'react'

function generateIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `adm-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function AdmissionModal({ bed, isSubmitting, submitError, onConfirm, onClose }) {
  // Generated once per modal mount so retries reuse the exact same key.
  const [idempotencyKey] = useState(generateIdempotencyKey)
  const [patientReference, setPatientReference] = useState('')
  const [validationError, setValidationError] = useState(null)
  const inputRef = useRef(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isSubmitting, onClose])

  const inlineError = validationError || submitError

  function handleSubmit(event) {
    event.preventDefault()

    const trimmedRef = patientReference.trim()
    if (!trimmedRef) {
      setValidationError('Enter an anonymous patient reference ID.')
      inputRef.current?.focus()
      return
    }

    setValidationError(null)
    onConfirm({
      bedId: bed.id,
      patientReference: trimmedRef,
      idempotencyKey,
    })
  }

  function handleBackdropClick(event) {
    if (event.target === event.currentTarget && !isSubmitting) {
      onClose()
    }
  }

  return (
    <>
      <div className="modal-backdrop fade show" aria-hidden="true" />
      <div
        className="modal fade show d-block"
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admission-modal-title"
        onClick={handleBackdropClick}
      >
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content border-0 shadow">
            <form onSubmit={handleSubmit} noValidate>
              <div className="modal-header">
                <div>
                  <h2
                    id="admission-modal-title"
                    className="modal-title h5 fw-bold text-dark mb-0"
                  >
                    Admit Patient — {bed.bedNumber}
                  </h2>
                  <p className="text-secondary small mb-0">
                    {bed.wardType} · {bed.wardName}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-close"
                  aria-label="Close admission dialog"
                  onClick={onClose}
                  disabled={isSubmitting}
                />
              </div>

              <div className="modal-body">
                <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
                  <span
                    className={`badge rounded-pill px-2 py-1 ${
                      bed.status === 'AVAILABLE'
                        ? 'bg-success-subtle text-success-emphasis border border-success-subtle'
                        : 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'
                    }`}
                  >
                    Current: {bed.status}
                  </span>
                  {typeof bed.version === 'number' && (
                    <span className="badge bg-light text-secondary border">
                      v{bed.version}
                    </span>
                  )}
                </div>

                {inlineError && (
                  <div className="alert alert-danger py-2 px-3 small" role="alert">
                    {inlineError}
                  </div>
                )}

                <div className="mb-3">
                  <label
                    htmlFor="patient-reference-input"
                    className="form-label fw-medium"
                  >
                    Patient Reference ID
                  </label>
                  <input
                    ref={inputRef}
                    id="patient-reference-input"
                    name="patientReference"
                    type="text"
                    className="form-control"
                    placeholder="PAT-2026-0042"
                    value={patientReference}
                    onChange={(event) => {
                      setPatientReference(event.target.value)
                      if (validationError) {
                        setValidationError(null)
                      }
                    }}
                    maxLength={64}
                    disabled={isSubmitting}
                    required
                  />
                  <div className="form-text">
                    Enter an anonymous hospital reference ID only — never patient
                    names or government IDs.
                  </div>
                </div>
              </div>

              <div className="modal-footer flex-column align-items-stretch gap-2">
                <div className="d-flex justify-content-end gap-2">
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
                    className="btn btn-sm btn-primary fw-semibold d-inline-flex align-items-center gap-2"
                    disabled={isSubmitting}
                  >
                    {isSubmitting && (
                      <span
                        className="spinner-border spinner-border-sm"
                        aria-hidden="true"
                      />
                    )}
                    <span>
                      {isSubmitting ? 'Admitting...' : 'Confirm Admission'}
                    </span>
                  </button>
                </div>

                <div className="border-top pt-2 d-flex justify-content-between align-items-center gap-2">
                  <span className="text-secondary small">Safe retry key</span>
                  <code className="badge bg-light text-secondary border fw-normal font-monospace text-wrap text-break">
                    Idempotency-Key: {idempotencyKey}
                  </code>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  )
}

export default AdmissionModal
