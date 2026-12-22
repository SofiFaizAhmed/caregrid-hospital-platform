import { useSelector } from 'react-redux'
import CareGridHeader from '../components/CareGridHeader.jsx'

function UserHomePage() {
  const user = useSelector((state) => state.auth.user)
  const displayName = user?.username || 'Guest'
  const savedCity = user?.savedCity || 'Not set'

  return (
    <div className="d-flex flex-column min-vh-100">
      <CareGridHeader />

      <main className="container py-4 py-md-5 flex-grow-1">
        <section
          className="card border-0 shadow-sm mb-4"
          aria-labelledby="public-home-heading"
        >
          <div className="card-body p-4 p-md-5">
            <span className="badge rounded-pill bg-success-subtle text-success-emphasis border border-success-subtle mb-3">
              Public Account
            </span>
            <h1
              id="public-home-heading"
              className="h3 fw-bold text-dark mb-2"
            >
              Hello, {displayName}. Wishing you a healthy day.
            </h1>
            <p className="text-secondary mb-4">
              Saved city:{' '}
              <strong className="text-dark">{savedCity}</strong>
            </p>

            <div
              className="alert alert-light border mb-0"
              role="status"
            >
              <strong className="d-block text-dark mb-1">
                Coming in Step 2
              </strong>
              <span className="small text-secondary">
                Live city hospital bed browsing and anonymous OPD token tracking
                will be integrated into this personal home view next. All data
                in CareGrid is currently fictional simulation data.
              </span>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Public Account</span>
          <span>No medical records or street addresses stored</span>
        </div>
      </footer>
    </div>
  )
}

export default UserHomePage
