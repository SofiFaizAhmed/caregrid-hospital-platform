import { useEffect, useRef, useState } from 'react'
import { useSelector, useStore } from 'react-redux'
import {
  ApiError,
  createPendingBeds,
  previewAddBeds,
} from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import {
  MAX_ADD_BEDS_QUANTITY,
  formatCapacitySummary,
  shouldRotateBedAddKey,
  validateAddBedsQuantity,
} from '../utils/adminBedCapacity.js'

function generateBedAddKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `beds-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function AddBedsPanel({ hospitalCode, wards = [], isLoadingWards = false, onBedsCreated }) {
  const store = useStore()
  const sessionId = useSelector((state) => state.auth.sessionId)

  const [selectedWardId, setSelectedWardId] = useState('')
  const [quantityInput, setQuantityInput] = useState('1')
  const [validationError, setValidationError] = useState(null)
  const [requestError, setRequestError] = useState(null)
  const [previewData, setPreviewData] = useState(null)
  const [createdBanner, setCreatedBanner] = useState(null)
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [idempotencyKey, setIdempotencyKey] = useState(generateBedAddKey)
  const [keyRotatedNotice, setKeyRotatedNotice] = useState(false)

  const lastSubmittedRef = useRef(null)
  const hadSubmitErrorRef = useRef(false)
  const activeAbortRef = useRef(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      activeAbortRef.current?.abort()
    }
  }, [])

  const effectiveWardId =
    selectedWardId && wards.some((w) => w.id === selectedWardId)
      ? selectedWardId
      : wards[0]?.id || ''

  const activeWard = wards.find((w) => w.id === effectiveWardId) || null

  function maybeRotateKey(nextWardId, nextQtyRaw) {
    const parsedCheck = validateAddBedsQuantity(nextQtyRaw)
    const nextQty = parsedCheck.valid ? parsedCheck.value : nextQtyRaw
    const shouldRotate = shouldRotateBedAddKey({
      previousKey: idempotencyKey,
      lastSubmittedParams: lastSubmittedRef.current,
      currentParams: { wardId: nextWardId, quantity: nextQty },
      hadError: hadSubmitErrorRef.current,
    })
    if (shouldRotate) {
      setIdempotencyKey(generateBedAddKey())
      lastSubmittedRef.current = null
      hadSubmitErrorRef.current = false
      setKeyRotatedNotice(true)
    }
  }

  function handleWardChange(event) {
    const nextWardId = event.target.value
    setSelectedWardId(nextWardId)
    setPreviewData(null)
    setRequestError(null)
    setValidationError(null)
    maybeRotateKey(nextWardId, quantityInput)
  }

  function handleQuantityChange(event) {
    const nextQty = event.target.value
    setQuantityInput(nextQty)
    setPreviewData(null)
    setRequestError(null)
    setValidationError(null)
    maybeRotateKey(effectiveWardId, nextQty)
  }

  function validateForm() {
    if (!hospitalCode || !effectiveWardId) {
      setValidationError('Select a ward before adding beds.')
      return null
    }
    const check = validateAddBedsQuantity(quantityInput)
    if (!check.valid) {
      setValidationError(check.error)
      return null
    }
    setValidationError(null)
    return check.value
  }

  async function handlePreview() {
    const quantity = validateForm()
    if (quantity === null) {
      return
    }

    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = sessionId

    setIsPreviewing(true)
    setRequestError(null)
    setCreatedBanner(null)

    try {
      const data = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          previewAddBeds({
            hospitalCode,
            wardId: effectiveWardId,
            quantity,
            accessToken: token,
            signal: controller.signal,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }
      setPreviewData(data)
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setRequestError(
        error instanceof ApiError
          ? error.message
          : 'Unable to preview proposed bed numbers right now.'
      )
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setIsPreviewing(false)
      }
    }
  }

  async function handleCreateSubmit(event) {
    event.preventDefault()
    const quantity = validateForm()
    if (quantity === null) {
      return
    }

    const requestParams = { wardId: effectiveWardId, quantity }
    const keyToUse = idempotencyKey

    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = sessionId

    lastSubmittedRef.current = requestParams
    hadSubmitErrorRef.current = false
    setKeyRotatedNotice(false)
    setIsSubmitting(true)
    setRequestError(null)
    setCreatedBanner(null)

    try {
      const data = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          createPendingBeds({
            hospitalCode,
            wardId: effectiveWardId,
            quantity,
            idempotencyKey: keyToUse,
            accessToken: token,
            signal: controller.signal,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }

      setPreviewData(null)
      setCreatedBanner({
        wardName: data.wardName,
        wardType: data.wardType,
        bedNumbers: data.bedNumbers,
        replayed: Boolean(data.replayed),
        physicalCapacity: data.physicalCapacity,
        operationalCapacity: data.operationalCapacity,
        availableCount: data.availableCount,
        pendingCount: data.pendingCount,
      })
      // Rotate key after a successful batch so the next submission is a new batch.
      setIdempotencyKey(generateBedAddKey())
      lastSubmittedRef.current = null
      hadSubmitErrorRef.current = false
      onBedsCreated?.()
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }

      hadSubmitErrorRef.current = true
      setRequestError(
        error instanceof ApiError
          ? error.message
          : 'Unable to create pending beds right now. You can safely retry with the same key.'
      )
      if (error instanceof ApiError && error.status === 409) {
        onBedsCreated?.()
      }
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setIsSubmitting(false)
      }
    }
  }

  const busy = isPreviewing || isSubmitting
  const activeCounts = activeWard ? formatCapacitySummary(activeWard) : null

  return (
    <section aria-labelledby="add-beds-heading">
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-2 mb-3">
        <div>
          <h1 id="add-beds-heading" className="h4 fw-bold text-dark mb-1">
            Add Beds — {hospitalCode}
          </h1>
          <p className="text-secondary small mb-0">
            New beds start as <strong>Awaiting Readiness Check</strong> and stay
            hidden from public capacity until verified ready.
          </p>
        </div>
      </div>

      {createdBanner && (
        <div className="alert alert-success border-0 shadow-sm mb-4" role="status" aria-live="polite">
          <div className="fw-bold mb-1">
            {createdBanner.replayed
              ? 'Request already processed — no duplicate beds were added'
              : `Added ${createdBanner.bedNumbers.length} bed(s) awaiting readiness check`}
          </div>
          <p className="small mb-1">
            Ward: <strong>{createdBanner.wardType} · {createdBanner.wardName}</strong>
          </p>
          <p className="small mb-2">
            Bed numbers:{' '}
            <code className="text-dark fw-semibold">
              {createdBanner.bedNumbers.join(', ')}
            </code>
          </p>
          <p className="small text-dark mb-1">
            <strong>Next step:</strong> A nurse can now open Beds &rarr; Awaiting
            Check &rarr; Verify Ready to complete cleaning and equipment checks.
          </p>
          <p className="small text-dark mb-2">
            Public hospital counts remain unchanged until readiness checks are
            completed.
          </p>
          <p className="small text-secondary mb-0">
            Updated ward totals — Physical:{' '}
            <strong className="text-dark">{createdBanner.physicalCapacity}</strong>{' '}
            · Operational:{' '}
            <strong className="text-dark">{createdBanner.operationalCapacity}</strong>{' '}
            · Available:{' '}
            <strong className="text-dark">{createdBanner.availableCount}</strong>{' '}
            · Pending Checks:{' '}
            <strong className="text-dark">{createdBanner.pendingCount}</strong>
          </p>
        </div>
      )}

      {(validationError || requestError) && (
        <div className="alert alert-danger border-0 shadow-sm mb-4 small" role="alert">
          {validationError || requestError}
        </div>
      )}

      <div className="card border-0 shadow-sm mb-4">
        <div className="card-body p-3 p-md-4">
          {isLoadingWards && wards.length === 0 ? (
            <div className="d-flex align-items-center gap-2 text-secondary small">
              <span className="spinner-border spinner-border-sm text-primary" aria-hidden="true" />
              <span>Loading hospital wards...</span>
            </div>
          ) : wards.length === 0 ? (
            <p className="text-secondary small mb-0">
              No wards are registered for this hospital yet. Refresh the Bed
              Grid or contact your system administrator.
            </p>
          ) : (
            <form onSubmit={handleCreateSubmit} noValidate>
              <div className="row g-3 align-items-end">
                <div className="col-12 col-md-7">
                  <label htmlFor="add-beds-ward-select" className="form-label fw-semibold small text-dark">
                    Target Ward
                  </label>
                  <select
                    id="add-beds-ward-select"
                    className="form-select"
                    value={effectiveWardId}
                    onChange={handleWardChange}
                    disabled={busy}
                  >
                    {wards.map((ward) => {
                      const c = formatCapacitySummary(ward)
                      return (
                        <option key={ward.id} value={ward.id}>
                          {ward.wardType} · {ward.name} (Phys {c.physicalCapacity} / Op {c.operationalCapacity} / Avail {c.availableCount} / Pend {c.pendingCount})
                        </option>
                      )
                    })}
                  </select>
                </div>

                <div className="col-12 col-md-5">
                  <label htmlFor="add-beds-quantity-input" className="form-label fw-semibold small text-dark">
                    Quantity (1–{MAX_ADD_BEDS_QUANTITY})
                  </label>
                  <input
                    id="add-beds-quantity-input"
                    type="number"
                    min={1}
                    max={MAX_ADD_BEDS_QUANTITY}
                    step={1}
                    inputMode="numeric"
                    className="form-control"
                    value={quantityInput}
                    onChange={handleQuantityChange}
                    disabled={busy}
                    required
                  />
                </div>
              </div>

              {activeCounts && (
                <div className="row g-2 mt-3">
                  <div className="col-6 col-sm-3">
                    <div className="bg-light border rounded-2 p-2 text-center">
                      <div className="text-secondary small">Physical</div>
                      <div className="fw-bold text-dark">{activeCounts.physicalCapacity}</div>
                    </div>
                  </div>
                  <div className="col-6 col-sm-3">
                    <div className="bg-light border rounded-2 p-2 text-center">
                      <div className="text-secondary small">Operational</div>
                      <div className="fw-bold text-dark">{activeCounts.operationalCapacity}</div>
                    </div>
                  </div>
                  <div className="col-6 col-sm-3">
                    <div className="bg-light border rounded-2 p-2 text-center">
                      <div className="text-success small">Available</div>
                      <div className="fw-bold text-success">{activeCounts.availableCount}</div>
                    </div>
                  </div>
                  <div className="col-6 col-sm-3">
                    <div className="bg-light border rounded-2 p-2 text-center">
                      <div className="text-info-emphasis small">Pending</div>
                      <div className="fw-bold text-info-emphasis">{activeCounts.pendingCount}</div>
                    </div>
                  </div>
                </div>
              )}

              {keyRotatedNotice && (
                <p className="small text-primary mb-0 mt-3" role="status" aria-live="polite">
                  Ward or quantity changed — started a fresh request.
                </p>
              )}

              <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mt-4 pt-3 border-top">
                <div className="small text-secondary">
                  Request reference:{' '}
                  <code className="badge bg-light text-secondary border fw-normal font-monospace text-wrap text-break">
                    {idempotencyKey.slice(0, 8)}
                  </code>
                </div>

                <div className="d-flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-outline-primary fw-semibold"
                    onClick={handlePreview}
                    disabled={busy}
                  >
                    {isPreviewing ? 'Previewing...' : 'Preview Beds'}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary fw-semibold"
                    disabled={busy}
                  >
                    {isSubmitting ? 'Adding...' : 'Add Beds for Readiness Check'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>

      {previewData && (
        <div className="card border-info-subtle bg-info-subtle shadow-sm" role="status" aria-live="polite">
          <div className="card-body p-3 p-md-4">
            <h2 className="h6 fw-bold text-info-emphasis mb-2">
              Preview — No beds added yet
            </h2>
            <p className="small text-dark mb-2">
              Proposed sequential bed numbers for{' '}
              <strong>
                {previewData.wardType} · {previewData.wardName}
              </strong>
              :{' '}
              <code className="text-dark fw-semibold">
                {previewData.proposedBedNumbers.join(', ')}
              </code>
            </p>
            <p className="small text-dark mb-0">
              Projected totals after creation — Physical:{' '}
              <strong>{previewData.projectedCounts?.physicalCapacity ?? previewData.physicalCapacity}</strong>{' '}
              · Operational:{' '}
              <strong>{previewData.projectedCounts?.operationalCapacity ?? previewData.operationalCapacity}</strong>{' '}
              (unchanged) · Available:{' '}
              <strong>{previewData.projectedCounts?.availableCount ?? previewData.availableCount}</strong>{' '}
              (unchanged) · Pending Checks:{' '}
              <strong>{previewData.projectedCounts?.pendingCount ?? previewData.pendingCount}</strong>
            </p>
          </div>
        </div>
      )}
    </section>
  )
}

export default AddBedsPanel
