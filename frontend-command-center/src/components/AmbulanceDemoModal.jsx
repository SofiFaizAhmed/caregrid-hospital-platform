import { useEffect } from 'react'

/**
 * Pure-React simulated ambulance dialog.
 * Strictly fictional demo only — never renders a real tel: link or dispatches anything.
 */
function AmbulanceDemoModal({ onClose }) {
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <>
      <div className="modal-backdrop fade show" aria-hidden="true" />
      <div
        className="modal fade show d-block"
        tabIndex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ambulance-demo-modal-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onClose()
          }
        }}
      >
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content border-0 shadow">
            <div className="modal-header">
              <div>
                <h2
                  id="ambulance-demo-modal-title"
                  className="modal-title h5 fw-bold text-dark mb-0"
                >
                  Call Ambulance · Demo Simulation
                </h2>
                <p className="text-secondary small mb-0">
                  Preview dialog only — no emergency action performed
                </p>
              </div>
              <button
                type="button"
                className="btn-close"
                aria-label="Close ambulance demo dialog"
                onClick={onClose}
              />
            </div>

            <div className="modal-body">
              <div className="alert alert-warning py-2 px-3 small mb-3" role="status">
                <strong className="d-block">Fictional Simulation Notice</strong>
                <span>
                  No phone call was placed and no ambulance was dispatched. This
                  button demonstrates where an emergency dispatch workflow would
                  appear in CareGrid.
                </span>
              </div>
              <p className="small text-secondary mb-0">
                If you are experiencing a real medical emergency, contact your
                local emergency services directly.
              </p>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-sm btn-primary fw-semibold"
                onClick={onClose}
              >
                Close Demo
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

export default AmbulanceDemoModal
