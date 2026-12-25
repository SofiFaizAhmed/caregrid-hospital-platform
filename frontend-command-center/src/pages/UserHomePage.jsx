import { useSelector } from 'react-redux'
import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'

function UserHomePage() {
  const user = useSelector((state) => state.auth.user)
  const sessionId = useSelector((state) => state.auth.sessionId)
  const displayName = user?.username || 'Guest'
  const savedCity = user?.savedCity || ''

  return (
    <div className="d-flex flex-column min-vh-100">
      <CareGridHeader />

      <main className="container py-4 py-md-5 flex-grow-1">
        <section
          className="card border-0 shadow-sm mb-4"
          aria-labelledby="public-home-heading"
        >
          <div className="card-body p-4">
            <span className="badge rounded-pill bg-success-subtle text-success-emphasis border border-success-subtle mb-2">
              Public Account
            </span>
            <h1
              id="public-home-heading"
              className="h3 fw-bold text-dark mb-1"
            >
              Hello, {displayName}. Wishing you a healthy day.
            </h1>
            <p className="text-secondary small mb-0">
              Saved city:{' '}
              <strong className="text-dark">
                {savedCity || 'Not set'}
              </strong>
            </p>
          </div>
        </section>

        <OpdTokenTracker key={sessionId} />

        <CityHospitalBrowser initialCity={savedCity} />
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Public Account</span>
          <span>Fictional simulation data · No medical records stored</span>
        </div>
      </footer>
    </div>
  )
}

export default UserHomePage
