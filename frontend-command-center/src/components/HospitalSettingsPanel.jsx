import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSelector, useStore } from 'react-redux'
import {
  ApiError,
  createHospitalDepartment,
  fetchHospitalDepartments,
  fetchHospitalProfile,
  updateHospitalDepartment,
  updateHospitalProfile,
} from '../services/api.js'
import { executeWithAuthRefresh } from '../store/authRefresh.js'
import {
  MAX_OPD_WAIT_MINS,
  MIN_OPD_WAIT_MINS,
  buildHospitalProfilePatch,
  getQueueUnresolvedCount,
  validateDepartmentRename,
  validateHospitalProfileForm,
  validateNewDepartmentForm,
} from '../utils/hospitalAdmin.js'

function HospitalSettingsPanel({ hospitalCode }) {
  const store = useStore()
  const sessionId = useSelector((state) => state.auth.sessionId)

  const [profile, setProfile] = useState(null)
  const [profileForm, setProfileForm] = useState({
    name: '',
    area: '',
    city: '',
    avgOpdWaitMins: '0',
  })
  const [profileStatus, setProfileStatus] = useState('idle') // 'idle' | 'loading' | 'loaded' | 'error'
  const [profileLoadError, setProfileLoadError] = useState(null)
  const [profileFieldErrors, setProfileFieldErrors] = useState({})
  const [profileSaveError, setProfileSaveError] = useState(null)
  const [profileSuccess, setProfileSuccess] = useState(null)
  const [isSavingProfile, setIsSavingProfile] = useState(false)

  const [departments, setDepartments] = useState([])
  const [deptStatus, setDeptStatus] = useState('idle') // 'idle' | 'loading' | 'loaded' | 'error'
  const [deptLoadError, setDeptLoadError] = useState(null)
  const [deptBanner, setDeptBanner] = useState(null) // { type: 'success' | 'conflict' | 'error', message }
  const [newDeptCode, setNewDeptCode] = useState('')
  const [newDeptName, setNewDeptName] = useState('')
  const [newDeptErrors, setNewDeptErrors] = useState({})
  const [isAddingDept, setIsAddingDept] = useState(false)
  const [showAddDeptForm, setShowAddDeptForm] = useState(false)

  const [editingQueueId, setEditingQueueId] = useState(null)
  const [editingName, setEditingName] = useState('')
  const [editingError, setEditingError] = useState(null)
  const [busyQueueId, setBusyQueueId] = useState(null)

  const activeAbortRef = useRef(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      activeAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!hospitalCode) {
      return undefined
    }
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = store.getState().auth.sessionId

    Promise.all([
      executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          fetchHospitalProfile({
            hospitalCode,
            accessToken: token,
            signal: controller.signal,
          })
      )
        .then((data) => {
          if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
            return
          }
          setProfile(data)
          setProfileForm({
            name: data.name || '',
            area: data.area || '',
            city: data.city || '',
            avgOpdWaitMins: String(data.avgOpdWaitMins ?? 0),
          })
          setProfileStatus('loaded')
          setProfileLoadError(null)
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
          setProfileStatus('error')
          setProfileLoadError(
            error instanceof ApiError
              ? error.message
              : 'Unable to load hospital profile right now.'
          )
        }),
      executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          fetchHospitalDepartments({
            hospitalCode,
            accessToken: token,
            signal: controller.signal,
          })
      )
        .then((data) => {
          if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
            return
          }
          setDepartments(data.queues)
          setDeptStatus('loaded')
          setDeptLoadError(null)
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
          setDeptStatus('error')
          setDeptLoadError(
            error instanceof ApiError
              ? error.message
              : 'Unable to load hospital departments right now.'
          )
        }),
    ])

    return () => {
      controller.abort()
    }
  }, [hospitalCode, sessionId, store])

  const handleReloadAll = useCallback(() => {
    if (!hospitalCode) {
      return
    }
    activeAbortRef.current?.abort()
    const controller = new AbortController()
    activeAbortRef.current = controller
    const requestSessionId = store.getState().auth.sessionId

    setProfileStatus('loading')
    setDeptStatus('loading')
    setProfileLoadError(null)
    setDeptLoadError(null)

    executeWithAuthRefresh(
      { getState: store.getState, dispatch: store.dispatch },
      (token) =>
        fetchHospitalProfile({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
          return
        }
        setProfile(data)
        setProfileForm({
          name: data.name || '',
          area: data.area || '',
          city: data.city || '',
          avgOpdWaitMins: String(data.avgOpdWaitMins ?? 0),
        })
        setProfileStatus('loaded')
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
        setProfileStatus('error')
        setProfileLoadError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load hospital profile right now.'
        )
      })

    executeWithAuthRefresh(
      { getState: store.getState, dispatch: store.dispatch },
      (token) =>
        fetchHospitalDepartments({
          hospitalCode,
          accessToken: token,
          signal: controller.signal,
        })
    )
      .then((data) => {
        if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
          return
        }
        setDepartments(data.queues)
        setDeptStatus('loaded')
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
        setDeptStatus('error')
        setDeptLoadError(
          error instanceof ApiError
            ? error.message
            : 'Unable to load hospital departments right now.'
        )
      })
  }, [hospitalCode, store])

  const pendingPatch = useMemo(
    () => buildHospitalProfilePatch(profile, profileForm),
    [profile, profileForm]
  )
  const hasProfileChanges = Object.keys(pendingPatch).length > 0

  function handleProfileFieldChange(field, value) {
    setProfileForm((prev) => ({ ...prev, [field]: value }))
    setProfileSuccess(null)
    setProfileSaveError(null)
    setProfileFieldErrors((prev) => {
      if (!prev[field]) {
        return prev
      }
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  async function handleSaveProfile(event) {
    event.preventDefault()
    if (!profile || !hospitalCode) {
      return
    }

    const validation = validateHospitalProfileForm(profileForm)
    if (!validation.valid) {
      setProfileFieldErrors(validation.errors)
      setProfileSuccess(null)
      setProfileSaveError('Please fix the highlighted hospital profile fields.')
      return
    }

    const patch = buildHospitalProfilePatch(profile, validation.cleaned)
    if (Object.keys(patch).length === 0) {
      return
    }

    const requestSessionId = store.getState().auth.sessionId
    setIsSavingProfile(true)
    setProfileFieldErrors({})
    setProfileSaveError(null)
    setProfileSuccess(null)

    try {
      const updated = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          updateHospitalProfile({
            hospitalCode,
            payload: patch,
            accessToken: token,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }
      setProfile(updated)
      setProfileForm({
        name: updated.name || '',
        area: updated.area || '',
        city: updated.city || '',
        avgOpdWaitMins: String(updated.avgOpdWaitMins ?? 0),
      })
      setProfileSuccess(
        'Hospital profile saved. Public hospital directory listings reflect the updated name, area, and city immediately.'
      )
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setProfileSaveError(
        error instanceof ApiError
          ? error.message
          : 'Unable to save hospital profile changes right now.'
      )
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setIsSavingProfile(false)
      }
    }
  }

  async function handleAddDepartment(event) {
    event.preventDefault()
    const validation = validateNewDepartmentForm({
      code: newDeptCode,
      name: newDeptName,
    })
    if (!validation.valid) {
      setNewDeptErrors(validation.errors)
      setDeptBanner(null)
      return
    }

    const requestSessionId = store.getState().auth.sessionId
    setIsAddingDept(true)
    setNewDeptErrors({})
    setDeptBanner(null)

    try {
      const created = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          createHospitalDepartment({
            hospitalCode,
            code: validation.cleaned.code,
            name: validation.cleaned.name,
            accessToken: token,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }
      setDepartments((prev) =>
        [...prev, created].sort((a, b) => a.code.localeCompare(b.code))
      )
      setNewDeptCode('')
      setNewDeptName('')
      setDeptBanner({
        type: 'success',
        message: `Added department "${created.name}" (${created.code}).`,
      })
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setDeptBanner({
        type: error instanceof ApiError && error.status === 409 ? 'conflict' : 'error',
        message:
          error instanceof ApiError
            ? error.message
            : 'Unable to add department right now.',
      })
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setIsAddingDept(false)
      }
    }
  }

  async function handleSaveRename(queue) {
    const check = validateDepartmentRename(editingName)
    if (!check.valid) {
      setEditingError(check.error)
      return
    }

    if (check.value === queue.name) {
      setEditingQueueId(null)
      setEditingError(null)
      return
    }

    const requestSessionId = store.getState().auth.sessionId
    setBusyQueueId(queue.id)
    setEditingError(null)
    setDeptBanner(null)

    try {
      const updated = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          updateHospitalDepartment({
            hospitalCode,
            queueId: queue.id,
            payload: { name: check.value },
            accessToken: token,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }
      setDepartments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      )
      setEditingQueueId(null)
      setEditingName('')
      setDeptBanner({
        type: 'success',
        message: `Renamed ${updated.code} to "${updated.name}". Historical tokens remain preserved.`,
      })
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      setEditingError(
        error instanceof ApiError
          ? error.message
          : 'Unable to rename department right now.'
      )
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setBusyQueueId(null)
      }
    }
  }

  async function handleToggleQueueActive(queue) {
    const nextActive = !queue.isActive
    const requestSessionId = store.getState().auth.sessionId
    setBusyQueueId(queue.id)
    setDeptBanner(null)

    try {
      const updated = await executeWithAuthRefresh(
        { getState: store.getState, dispatch: store.dispatch },
        (token) =>
          updateHospitalDepartment({
            hospitalCode,
            queueId: queue.id,
            payload: { isActive: nextActive },
            accessToken: token,
          })
      )
      if (!isMountedRef.current || store.getState().auth.sessionId !== requestSessionId) {
        return
      }
      setDepartments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      )
      setDeptBanner({
        type: 'success',
        message: updated.isActive
          ? `Activated ${updated.code} (${updated.name}).`
          : `Deactivated ${updated.code} (${updated.name}). Historical tokens remain preserved.`,
      })
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        error?.name === 'StaleSessionError' ||
        !isMountedRef.current ||
        store.getState().auth.sessionId !== requestSessionId
      ) {
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        setDeptBanner({
          type: 'conflict',
          message: `${error.message} Complete or cancel today's unresolved tokens before deactivating ${queue.code}.`,
        })
      } else {
        setDeptBanner({
          type: 'error',
          message:
            error instanceof ApiError
              ? error.message
              : 'Unable to update department status right now.',
        })
      }
    } finally {
      if (isMountedRef.current && store.getState().auth.sessionId === requestSessionId) {
        setBusyQueueId(null)
      }
    }
  }

  const isLoadingProfile =
    profileStatus === 'loading' || (profileStatus === 'idle' && Boolean(hospitalCode))
  const isLoadingDepts =
    deptStatus === 'loading' || (deptStatus === 'idle' && Boolean(hospitalCode))

  return (
    <section aria-labelledby="hospital-settings-heading">
      <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-2 mb-4">
        <div>
          <h1 id="hospital-settings-heading" className="h3 fw-bold text-dark mb-1">
            Hospital &amp; Departments — {hospitalCode}
          </h1>
          <p className="text-secondary small mb-0">
            Update hospital directory details and manage OPD departments safely.
            Emergency phone and hospital identifiers remain read-only.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-sm btn-outline-primary fw-semibold flex-shrink-0"
          onClick={handleReloadAll}
          disabled={isLoadingProfile || isLoadingDepts}
        >
          {isLoadingProfile || isLoadingDepts ? 'Refreshing...' : 'Refresh Settings'}
        </button>
      </div>

      {/* Hospital Details Card */}
      <div className="card border-0 shadow-sm mb-4">
        <div className="card-header bg-white border-bottom py-3">
          <h2 className="h5 fw-bold text-dark mb-0">Hospital Details</h2>
          <p className="text-secondary small mb-0">
            Updating <strong>Name</strong>, <strong>Area</strong>, or{' '}
            <strong>City</strong> updates the public hospital directory
            immediately.
          </p>
        </div>

        <div className="card-body p-3 p-md-4">
          {profileLoadError && (
            <div className="alert alert-danger small" role="alert">
              {profileLoadError}
            </div>
          )}

          {isLoadingProfile && !profile ? (
            <div className="d-flex align-items-center gap-2 text-secondary small">
              <span className="spinner-border spinner-border-sm text-primary" aria-hidden="true" />
              <span>Loading hospital profile...</span>
            </div>
          ) : profile ? (
            <form onSubmit={handleSaveProfile} noValidate>
              {profileSuccess && (
                <div className="alert alert-success small" role="status" aria-live="polite">
                  {profileSuccess}
                </div>
              )}
              {profileSaveError && (
                <div className="alert alert-danger small" role="alert">
                  {profileSaveError}
                </div>
              )}

              <div className="row g-3">
                <div className="col-12 col-md-6">
                  <label htmlFor="hospital-profile-name" className="form-label small fw-semibold text-dark">
                    Hospital Name
                  </label>
                  <input
                    id="hospital-profile-name"
                    type="text"
                    className={`form-control ${profileFieldErrors.name ? 'is-invalid' : ''}`}
                    maxLength={200}
                    value={profileForm.name}
                    onChange={(e) => handleProfileFieldChange('name', e.target.value)}
                    disabled={isSavingProfile}
                  />
                  {profileFieldErrors.name && (
                    <div className="invalid-feedback">{profileFieldErrors.name}</div>
                  )}
                </div>

                <div className="col-12 col-md-6">
                  <label htmlFor="hospital-profile-area" className="form-label small fw-semibold text-dark">
                    Area / District
                  </label>
                  <input
                    id="hospital-profile-area"
                    type="text"
                    className={`form-control ${profileFieldErrors.area ? 'is-invalid' : ''}`}
                    maxLength={120}
                    value={profileForm.area}
                    onChange={(e) => handleProfileFieldChange('area', e.target.value)}
                    disabled={isSavingProfile}
                  />
                  {profileFieldErrors.area && (
                    <div className="invalid-feedback">{profileFieldErrors.area}</div>
                  )}
                </div>

                <div className="col-12 col-md-6">
                  <label htmlFor="hospital-profile-city" className="form-label small fw-semibold text-dark">
                    City
                  </label>
                  <input
                    id="hospital-profile-city"
                    type="text"
                    className={`form-control ${profileFieldErrors.city ? 'is-invalid' : ''}`}
                    maxLength={120}
                    value={profileForm.city}
                    onChange={(e) => handleProfileFieldChange('city', e.target.value)}
                    disabled={isSavingProfile}
                  />
                  {profileFieldErrors.city && (
                    <div className="invalid-feedback">{profileFieldErrors.city}</div>
                  )}
                </div>

                <div className="col-12 col-md-6">
                  <label htmlFor="hospital-profile-wait" className="form-label small fw-semibold text-dark">
                    Estimated OPD Wait (mins, {MIN_OPD_WAIT_MINS}–{MAX_OPD_WAIT_MINS})
                  </label>
                  <input
                    id="hospital-profile-wait"
                    type="number"
                    min={MIN_OPD_WAIT_MINS}
                    max={MAX_OPD_WAIT_MINS}
                    step={1}
                    inputMode="numeric"
                    className={`form-control ${profileFieldErrors.avgOpdWaitMins ? 'is-invalid' : ''}`}
                    value={profileForm.avgOpdWaitMins}
                    onChange={(e) =>
                      handleProfileFieldChange('avgOpdWaitMins', e.target.value)
                    }
                    disabled={isSavingProfile}
                  />
                  {profileFieldErrors.avgOpdWaitMins && (
                    <div className="invalid-feedback">
                      {profileFieldErrors.avgOpdWaitMins}
                    </div>
                  )}
                </div>
              </div>

              <hr className="my-4" />

              <div className="row g-3">
                <div className="col-12 col-md-4">
                  <div className="small text-secondary fw-semibold">
                    Hospital Code (read-only)
                  </div>
                  <div className="form-control-plaintext fw-semibold text-dark py-1">
                    <code>{profile.code}</code>
                  </div>
                </div>

                <div className="col-12 col-md-4">
                  <div className="small text-secondary fw-semibold">
                    Emergency Phone (read-only)
                  </div>
                  <div className="form-control-plaintext fw-semibold text-dark py-1">
                    {profile.emergencyPhone}
                  </div>
                  <div className="form-text mt-0">
                    Managed outside this panel for safety; never edited here.
                  </div>
                </div>

                <div className="col-12 col-md-4">
                  <div className="small text-secondary fw-semibold">
                    Public Status (read-only)
                  </div>
                  <div className="py-1">
                    <span
                      className={`badge rounded-pill border ${
                        profile.publicStatusPaused
                          ? 'bg-warning-subtle text-warning-emphasis border-warning-subtle'
                          : 'bg-success-subtle text-success-emphasis border-success-subtle'
                      }`}
                    >
                      {profile.publicStatusPaused ? 'Availability Paused' : 'Live'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="d-flex justify-content-end mt-4">
                <button
                  type="submit"
                  className="btn btn-primary fw-semibold"
                  disabled={!hasProfileChanges || isSavingProfile}
                >
                  {isSavingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>

      {/* Departments / OPD Queues Card */}
      <div className="card border-0 shadow-sm">
        <div className="card-header bg-white border-bottom py-3 d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-2">
          <div>
            <h2 className="h5 fw-bold text-dark mb-0">
              Departments / OPD Queues
            </h2>
            <p className="text-secondary small mb-0">
              Add, rename, activate, or pause OPD departments. A department
              cannot be paused while patients remain in today&rsquo;s queue.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary fw-semibold flex-shrink-0 align-self-start align-self-sm-auto"
            aria-expanded={showAddDeptForm}
            onClick={() => setShowAddDeptForm((prev) => !prev)}
          >
            {showAddDeptForm ? 'Hide Form' : '+ Add Department'}
          </button>
        </div>

        <div className="card-body p-3 p-md-4">
          {deptLoadError && (
            <div className="alert alert-danger small" role="alert">
              {deptLoadError}
            </div>
          )}

          {deptBanner && (
            <div
              className={`alert ${
                deptBanner.type === 'success'
                  ? 'alert-success'
                  : deptBanner.type === 'conflict'
                    ? 'alert-warning'
                    : 'alert-danger'
              } small d-flex align-items-start justify-content-between gap-2`}
              role={deptBanner.type === 'success' ? 'status' : 'alert'}
              aria-live={deptBanner.type === 'success' ? 'polite' : 'assertive'}
            >
              <span>{deptBanner.message}</span>
              <button
                type="button"
                className="btn-close flex-shrink-0"
                aria-label="Dismiss department message"
                onClick={() => setDeptBanner(null)}
              />
            </div>
          )}

          {/* Collapsible Add Department Form */}
          {showAddDeptForm && (
            <form onSubmit={handleAddDepartment} className="bg-light border rounded-2 p-3 mb-4" noValidate>
              <h3 className="h6 fw-bold text-dark mb-3">Add Department</h3>
              <div className="row g-3 align-items-start">
                <div className="col-12 col-md-4">
                  <label htmlFor="new-dept-code" className="form-label small fw-semibold text-dark">
                    Queue Code
                  </label>
                  <input
                    id="new-dept-code"
                    type="text"
                    className={`form-control form-control-sm ${newDeptErrors.code ? 'is-invalid' : ''}`}
                    placeholder="e.g. PED-OPD"
                    maxLength={32}
                    value={newDeptCode}
                    onChange={(e) => {
                      setNewDeptCode(e.target.value)
                      if (newDeptErrors.code) {
                        setNewDeptErrors((prev) => ({ ...prev, code: undefined }))
                      }
                    }}
                    disabled={isAddingDept}
                  />
                  {newDeptErrors.code && (
                    <div className="invalid-feedback">{newDeptErrors.code}</div>
                  )}
                </div>

                <div className="col-12 col-md-5">
                  <label htmlFor="new-dept-name" className="form-label small fw-semibold text-dark">
                    Department Name
                  </label>
                  <input
                    id="new-dept-name"
                    type="text"
                    className={`form-control form-control-sm ${newDeptErrors.name ? 'is-invalid' : ''}`}
                    placeholder="e.g. Pediatrics OPD"
                    maxLength={120}
                    value={newDeptName}
                    onChange={(e) => {
                      setNewDeptName(e.target.value)
                      if (newDeptErrors.name) {
                        setNewDeptErrors((prev) => ({ ...prev, name: undefined }))
                      }
                    }}
                    disabled={isAddingDept}
                  />
                  {newDeptErrors.name && (
                    <div className="invalid-feedback">{newDeptErrors.name}</div>
                  )}
                </div>

                <div className="col-12 col-md-3 d-grid align-self-md-end pt-md-4">
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary fw-semibold"
                    disabled={isAddingDept}
                  >
                    {isAddingDept ? 'Adding...' : 'Add Department'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {isLoadingDepts && departments.length === 0 ? (
            <div className="d-flex align-items-center gap-2 text-secondary small">
              <span className="spinner-border spinner-border-sm text-primary" aria-hidden="true" />
              <span>Loading departments...</span>
            </div>
          ) : departments.length === 0 ? (
            <p className="text-secondary small mb-0">
              No OPD departments configured for {hospitalCode} yet.
            </p>
          ) : (
            <>
              {/* Mobile stacked cards (no horizontal table scrolling) */}
              <div className="d-md-none d-flex flex-column gap-2">
                {departments.map((queue) => {
                  const isEditing = editingQueueId === queue.id
                  const isBusy = busyQueueId === queue.id
                  const unresolvedToday = getQueueUnresolvedCount(queue)

                  return (
                    <article key={queue.id} className="border rounded-3 p-3 bg-white">
                      <div className="d-flex align-items-start justify-content-between gap-2 mb-2">
                        <div>
                          <div className="fw-bold text-dark">{queue.name}</div>
                          <span className="small text-secondary font-monospace">
                            {queue.code}
                          </span>
                        </div>
                        <span
                          className={`badge rounded-pill border flex-shrink-0 ${
                            queue.isActive
                              ? 'bg-success-subtle text-success-emphasis border-success-subtle'
                              : 'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle'
                          }`}
                        >
                          {queue.isActive ? 'Active' : 'Paused'}
                        </span>
                      </div>

                      <p className="small text-secondary mb-2">
                        Active patients today:{' '}
                        <strong className="text-dark">{unresolvedToday}</strong>
                      </p>

                      {isEditing ? (
                        <div>
                          <input
                            type="text"
                            aria-label={`Rename ${queue.code}`}
                            className={`form-control form-control-sm mb-2 ${editingError ? 'is-invalid' : ''}`}
                            maxLength={120}
                            value={editingName}
                            onChange={(e) => {
                              setEditingName(e.target.value)
                              if (editingError) {
                                setEditingError(null)
                              }
                            }}
                            disabled={isBusy}
                          />
                          {editingError && (
                            <div className="text-danger small mb-2">
                              {editingError}
                            </div>
                          )}
                          <div className="d-flex gap-2">
                            <button
                              type="button"
                              className="btn btn-sm btn-primary fw-semibold flex-grow-1"
                              onClick={() => handleSaveRename(queue)}
                              disabled={isBusy}
                            >
                              {isBusy ? 'Saving...' : 'Save'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary flex-grow-1"
                              onClick={() => {
                                setEditingQueueId(null)
                                setEditingError(null)
                              }}
                              disabled={isBusy}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="d-flex gap-2">
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary flex-grow-1"
                            onClick={() => {
                              setEditingQueueId(queue.id)
                              setEditingName(queue.name)
                              setEditingError(null)
                              setDeptBanner(null)
                            }}
                            disabled={isBusy}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className={`btn btn-sm flex-grow-1 ${
                              queue.isActive
                                ? 'btn-outline-warning'
                                : 'btn-outline-success'
                            }`}
                            onClick={() => handleToggleQueueActive(queue)}
                            disabled={isBusy}
                          >
                            {isBusy
                              ? 'Updating...'
                              : queue.isActive
                                ? 'Pause'
                                : 'Activate'}
                          </button>
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>

              {/* Desktop table view */}
              <div className="table-responsive d-none d-md-block">
                <table className="table table-hover align-middle mb-0 small">
                  <thead className="table-light">
                    <tr>
                      <th scope="col">Code</th>
                      <th scope="col">Department Name</th>
                      <th scope="col">Status</th>
                      <th scope="col">Active Today</th>
                      <th scope="col" className="text-end">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {departments.map((queue) => {
                      const isEditing = editingQueueId === queue.id
                      const isBusy = busyQueueId === queue.id
                      const unresolvedToday = getQueueUnresolvedCount(queue)

                      return (
                        <tr key={queue.id}>
                          <td className="text-nowrap">
                            <code className="fw-semibold text-dark">{queue.code}</code>
                          </td>
                          <td style={{ minWidth: '14rem' }}>
                            {isEditing ? (
                              <div>
                                <div className="d-flex flex-wrap gap-2">
                                  <input
                                    type="text"
                                    aria-label={`Rename ${queue.code}`}
                                    className={`form-control form-control-sm ${editingError ? 'is-invalid' : ''}`}
                                    style={{ maxWidth: '16rem' }}
                                    maxLength={120}
                                    value={editingName}
                                    onChange={(e) => {
                                      setEditingName(e.target.value)
                                      if (editingError) {
                                        setEditingError(null)
                                      }
                                    }}
                                    disabled={isBusy}
                                  />
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary fw-semibold"
                                    onClick={() => handleSaveRename(queue)}
                                    disabled={isBusy}
                                  >
                                    {isBusy ? 'Saving...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    onClick={() => {
                                      setEditingQueueId(null)
                                      setEditingError(null)
                                    }}
                                    disabled={isBusy}
                                  >
                                    Cancel
                                  </button>
                                </div>
                                {editingError && (
                                  <div className="text-danger small mt-1">
                                    {editingError}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="fw-semibold text-dark">{queue.name}</span>
                            )}
                          </td>
                          <td>
                            <span
                              className={`badge rounded-pill border ${
                                queue.isActive
                                  ? 'bg-success-subtle text-success-emphasis border-success-subtle'
                                  : 'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle'
                              }`}
                            >
                              {queue.isActive ? 'Active' : 'Paused'}
                            </span>
                          </td>
                          <td className="text-dark fw-semibold">{unresolvedToday}</td>
                          <td className="text-end text-nowrap">
                            {!isEditing && (
                              <div className="d-inline-flex gap-2">
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline-primary"
                                  onClick={() => {
                                    setEditingQueueId(queue.id)
                                    setEditingName(queue.name)
                                    setEditingError(null)
                                    setDeptBanner(null)
                                  }}
                                  disabled={isBusy}
                                >
                                  Rename
                                </button>
                                <button
                                  type="button"
                                  className={`btn btn-sm ${
                                    queue.isActive
                                      ? 'btn-outline-warning'
                                      : 'btn-outline-success'
                                  }`}
                                  onClick={() => handleToggleQueueActive(queue)}
                                  disabled={isBusy}
                                >
                                  {isBusy
                                    ? 'Updating...'
                                    : queue.isActive
                                      ? 'Pause'
                                      : 'Activate'}
                                </button>
                              </div>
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
      </div>
    </section>
  )
}

export default HospitalSettingsPanel
