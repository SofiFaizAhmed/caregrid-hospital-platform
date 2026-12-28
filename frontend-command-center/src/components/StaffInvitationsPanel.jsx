import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector, useStore } from 'react-redux'
import {
  ApiError,
  createHospitalInvitation,
  listHospitalInvitations,
  revokeHospitalInvitation,
} from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import {
  INVITATION_EXPIRY_OPTIONS,
  INVITATION_ROLE_OPTIONS,
  formatInvitationExpiry,
  formatInvitationRoleLabel,
  getInvitationStatusMeta,
  validateCreateInvitationForm,
} from '../utils/staffInvitations.js'

function StaffInvitationsPanel({ hospitalCode }) {
  const store = useStore()
  const sessionId = useSelector((state) => state.auth.sessionId)

  const [invitations, setInvitations] = useState([])
  const [listStatus, setListStatus] = useState('idle') // 'idle' | 'loading' | 'loaded' | 'error'
  const [listError, setListError] = useState(null)

  const [role, setRole] = useState('TRIAGE_NURSE')
  const [intendedEmail, setIntendedEmail] = useState('')
  const [expiresHours, setExpiresHours] = useState(48)
  const [formErrors, setFormErrors] = useState({})
  const [createError, setCreateError] = useState(null)
  const [isCreating, setIsCreating] = useState(false)
  const [showCreateForm, setShowCreateForm] = useState(false)

  // One-time invitation code lives only in component memory until dismissed.
  const [createdInvite, setCreatedInvite] = useState(null)
  const [copyFeedback, setCopyFeedback] = useState('')

  const [actionBanner, setActionBanner] = useState(null) // { type: 'success' | 'warning' | 'error', message }
  const [revokingId, setRevokingId] = useState(null)

  const activeAbortRef = useRef(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      activeAbortRef.current?.abort()
    }
  }, [])

  const loadInvitations = useCallback(() => {
    if (!hospitalCode) {
      return
    }
    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = store.getState().auth.sessionId

    setListStatus('loading')
    setListError(null)

    executeWithAuthRefresh(
      { getState: store.getState, dispatch: store.dispatch },
      (token) =>
        listHospitalInvitations({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (
          !isMountedRef.current ||
          store.getState().auth.sessionId !== requestSessionId
        ) {
          return
        }
        setInvitations(data.invitations)
        setListStatus('loaded')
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
        setListStatus('error')
        setListError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load invitations right now.'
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
        listHospitalInvitations({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (
          !isMountedRef.current ||
          store.getState().auth.sessionId !== requestSessionId
        ) {
          return
        }
        setInvitations(data.invitations)
        setListStatus('loaded')
        setListError(null)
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
        setListStatus('error')
        setListError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load invitations right now.'
        )
      })

    return () => {
      controller.abort()
    }
  }, [hospitalCode, sessionId, store])

  async function handleCreateSubmit(event) {
    event.preventDefault()
    const validationErrors = validateCreateInvitationForm({
      role,
      intendedEmail,
      expiresHours,
    })
    setFormErrors(validationErrors)
    setCreateError(null)
    setActionBanner(null)
    setCopyFeedback('')

    if (Object.keys(validationErrors).length > 0) {
      return
    }

    const requestSessionId = store.getState().auth.sessionId
    setIsCreating(true)
    try {
      const created = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          createHospitalInvitation({
            hospitalCode,
            role,
            intendedEmail,
            expiresHours,
            accessToken: token,
          })
      )
      if (
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setCreatedInvite(created)
      setIntendedEmail('')
      setFormErrors({})
      setShowCreateForm(false)
      const { invitationCode: _omit, ...listRow } = created
      setInvitations((prev) => [listRow, ...prev])
      setListStatus('loaded')
    } catch (error) {
      if (
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setCreateError(
        error instanceof ApiError
          ? error.message
          : 'Unable to create invitation right now.'
      )
    } finally {
      if (
        isMountedRef.current &&
        store.getState().auth.sessionId === requestSessionId
      ) {
        setIsCreating(false)
      }
    }
  }

  async function handleCopyCode() {
    if (!createdInvite?.invitationCode) {
      return
    }
    try {
      await navigator.clipboard.writeText(createdInvite.invitationCode)
      setCopyFeedback('Invitation code copied.')
    } catch {
      setCopyFeedback('Select and copy the code manually.')
    }
  }

  function handleDismissCreatedInvite() {
    setCreatedInvite(null)
    setCopyFeedback('')
  }

  async function handleRevoke(invitation) {
    const requestSessionId = store.getState().auth.sessionId
    setRevokingId(invitation.id)
    setActionBanner(null)

    try {
      const updated = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          revokeHospitalInvitation({
            hospitalCode,
            invitationId: invitation.id,
            accessToken: token,
          })
      )
      if (
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setInvitations((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      )
      setActionBanner({
        type: 'success',
        message: `Invitation ${updated.codePrefix}… has been revoked.`,
      })
    } catch (error) {
      if (
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        setActionBanner({
          type: 'warning',
          message:
            error.message ||
            'This invitation was already used or revoked. Refreshing list.',
        })
        loadInvitations()
      } else {
        setActionBanner({
          type: 'error',
          message:
            error instanceof ApiError
              ? error.message
              : 'Unable to revoke this invitation right now.',
        })
      }
    } finally {
      if (
        isMountedRef.current &&
        store.getState().auth.sessionId === requestSessionId
      ) {
        setRevokingId(null)
      }
    }
  }

  const isLoadingList =
    listStatus === 'loading' || (listStatus === 'idle' && Boolean(hospitalCode))

  return (
    <section
      className="card border-0 shadow-sm mt-4"
      aria-labelledby="staff-invitations-heading"
    >
      <div className="card-body p-3 p-md-4">
        <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2 mb-3">
          <div>
            <h2
              id="staff-invitations-heading"
              className="h5 fw-bold text-dark mb-1"
            >
              Staff Invitations
            </h2>
            <p className="text-secondary small mb-0">
              Create single-use invitations for Triage Nurses and Doctors at{' '}
              <strong>{hospitalCode}</strong>.
            </p>
          </div>
          <div className="d-flex flex-wrap gap-2 align-self-start align-self-sm-auto">
            <button
              type="button"
              className="btn btn-sm btn-primary fw-semibold"
              aria-expanded={showCreateForm}
              onClick={() => setShowCreateForm((prev) => !prev)}
            >
              {showCreateForm ? 'Hide Form' : '+ Create Invitation'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline-primary fw-semibold"
              onClick={loadInvitations}
              disabled={isLoadingList}
            >
              {isLoadingList ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* One-time invitation code display */}
        {createdInvite && (
          <div
            className="alert alert-warning border-warning-subtle mb-4"
            role="status"
            aria-live="polite"
          >
            <div className="d-flex flex-column flex-md-row align-items-md-start justify-content-between gap-2 mb-2">
              <div>
                <h3 className="h6 fw-bold text-dark mb-1">
                  One-Time Invitation Code Ready
                </h3>
                <p className="small text-dark mb-0">
                  Copy and share this invitation code now. For security, it
                  cannot be shown again once dismissed.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary fw-semibold flex-shrink-0"
                onClick={handleDismissCreatedInvite}
              >
                Dismiss
              </button>
            </div>

            <div className="bg-white border rounded-2 p-2 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2">
              <code className="text-dark fw-semibold user-select-all text-break">
                {createdInvite.invitationCode}
              </code>
              <button
                type="button"
                className="btn btn-sm btn-primary fw-semibold flex-shrink-0"
                onClick={handleCopyCode}
              >
                Copy Code
              </button>
            </div>
            {copyFeedback && (
              <p className="small text-dark fw-medium mt-2 mb-0">
                {copyFeedback}
              </p>
            )}
          </div>
        )}

        {/* Collapsible Create Invitation form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateSubmit}
            noValidate
            className="bg-light border rounded-3 p-3 mb-4"
          >
            <h3 className="h6 fw-semibold text-dark mb-3">Create Invitation</h3>

            {createError && (
              <div className="alert alert-danger py-2 px-3 small" role="alert">
                {createError}
              </div>
            )}

            <div className="row g-2 align-items-end">
              <div className="col-12 col-md-3">
                <label
                  htmlFor="invite-create-role"
                  className="form-label small fw-medium text-dark mb-1"
                >
                  Role
                </label>
                <select
                  id="invite-create-role"
                  className={`form-select form-select-sm ${
                    formErrors.role ? 'is-invalid' : ''
                  }`}
                  value={role}
                  onChange={(event) => {
                    setRole(event.target.value)
                    if (formErrors.role) {
                      setFormErrors((prev) => ({ ...prev, role: undefined }))
                    }
                  }}
                  disabled={isCreating}
                >
                  {INVITATION_ROLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-12 col-md-4">
                <label
                  htmlFor="invite-create-email"
                  className="form-label small fw-medium text-dark mb-1"
                >
                  Invited Email
                </label>
                <input
                  id="invite-create-email"
                  type="email"
                  className={`form-control form-control-sm ${
                    formErrors.intendedEmail ? 'is-invalid' : ''
                  }`}
                  placeholder="name@hospital.example"
                  value={intendedEmail}
                  onChange={(event) => {
                    setIntendedEmail(event.target.value)
                    if (formErrors.intendedEmail) {
                      setFormErrors((prev) => ({
                        ...prev,
                        intendedEmail: undefined,
                      }))
                    }
                  }}
                  disabled={isCreating}
                  required
                />
                {formErrors.intendedEmail && (
                  <div className="invalid-feedback">
                    {formErrors.intendedEmail}
                  </div>
                )}
              </div>

              <div className="col-12 col-md-2">
                <label
                  htmlFor="invite-create-expiry"
                  className="form-label small fw-medium text-dark mb-1"
                >
                  Expiry
                </label>
                <select
                  id="invite-create-expiry"
                  className={`form-select form-select-sm ${
                    formErrors.expiresHours ? 'is-invalid' : ''
                  }`}
                  value={expiresHours}
                  onChange={(event) => setExpiresHours(Number(event.target.value))}
                  disabled={isCreating}
                >
                  {INVITATION_EXPIRY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-12 col-md-3">
                <button
                  type="submit"
                  className="btn btn-sm btn-primary fw-semibold w-100"
                  disabled={isCreating}
                >
                  {isCreating ? 'Creating...' : 'Create Invitation'}
                </button>
              </div>
            </div>
          </form>
        )}

        {actionBanner && (
          <div
            className={`alert py-2 px-3 small ${
              actionBanner.type === 'success'
                ? 'alert-success'
                : actionBanner.type === 'warning'
                  ? 'alert-warning'
                  : 'alert-danger'
            }`}
            role={actionBanner.type === 'success' ? 'status' : 'alert'}
          >
            {actionBanner.message}
          </div>
        )}

        {listError && (
          <div className="alert alert-danger py-2 px-3 small" role="alert">
            {listError}
          </div>
        )}

        {isLoadingList && invitations.length === 0 ? (
          <div className="text-center py-4 text-secondary small" role="status">
            <span
              className="spinner-border spinner-border-sm me-2"
              aria-hidden="true"
            />
            Loading invitations…
          </div>
        ) : invitations.length === 0 ? (
          <p className="text-secondary small mb-0">
            No invitations have been created for this hospital yet.
          </p>
        ) : (
          <>
            {/* Mobile stacked invitation cards */}
            <div className="d-md-none d-flex flex-column gap-2">
              {invitations.map((invitation) => {
                const statusMeta = getInvitationStatusMeta(invitation.status)
                const isActive = invitation.status === 'ACTIVE'
                const isRevoking = revokingId === invitation.id
                return (
                  <article key={invitation.id} className="border rounded-3 p-3 bg-white">
                    <div className="d-flex align-items-start justify-content-between gap-2 mb-1">
                      <div>
                        <div className="fw-semibold text-dark small">
                          {formatInvitationRoleLabel(invitation.role)}
                        </div>
                        <div className="small text-secondary font-monospace">
                          {invitation.codePrefix}…
                        </div>
                      </div>
                      <span className={`badge rounded-pill ${statusMeta.badgeClass}`}>
                        {statusMeta.label}
                      </span>
                    </div>
                    <div className="small text-secondary mb-2">
                      <div>{invitation.maskedRecipient || '—'}</div>
                      <div>Expires: {formatInvitationExpiry(invitation.expiresAt)}</div>
                    </div>
                    {isActive && (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-danger w-100"
                        onClick={() => handleRevoke(invitation)}
                        disabled={isRevoking}
                      >
                        {isRevoking ? 'Revoking...' : 'Revoke'}
                      </button>
                    )}
                  </article>
                )
              })}
            </div>

            {/* Desktop table view */}
            <div className="table-responsive d-none d-md-block">
              <table className="table table-sm align-middle mb-0">
                <thead className="table-light">
                  <tr>
                    <th scope="col" className="small">
                      Prefix
                    </th>
                    <th scope="col" className="small">
                      Role
                    </th>
                    <th scope="col" className="small">
                      Recipient
                    </th>
                    <th scope="col" className="small">
                      Status
                    </th>
                    <th scope="col" className="small">
                      Expires
                    </th>
                    <th scope="col" className="small text-end">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((invitation) => {
                    const statusMeta = getInvitationStatusMeta(invitation.status)
                    const isActive = invitation.status === 'ACTIVE'
                    const isRevoking = revokingId === invitation.id
                    return (
                      <tr key={invitation.id}>
                        <td className="small font-monospace">
                          {invitation.codePrefix}…
                        </td>
                        <td className="small">
                          {formatInvitationRoleLabel(invitation.role)}
                        </td>
                        <td className="small text-secondary">
                          {invitation.maskedRecipient || '—'}
                        </td>
                        <td>
                          <span
                            className={`badge rounded-pill ${statusMeta.badgeClass}`}
                          >
                            {statusMeta.label}
                          </span>
                        </td>
                        <td className="small text-secondary">
                          {formatInvitationExpiry(invitation.expiresAt)}
                        </td>
                        <td className="text-end">
                          {isActive ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-danger"
                              onClick={() => handleRevoke(invitation)}
                              disabled={isRevoking}
                            >
                              {isRevoking ? 'Revoking...' : 'Revoke'}
                            </button>
                          ) : (
                            <span className="small text-secondary">—</span>
                          )}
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
    </section>
  )
}

export default StaffInvitationsPanel
