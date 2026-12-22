import CareGridHeader from '../components/CareGridHeader.jsx'
import CityHospitalBrowser from '../components/CityHospitalBrowser.jsx'
import OpdTokenTracker from '../components/OpdTokenTracker.jsx'

function GuestHospitalsPage() {
  return (
    <div className="d-flex flex-column min-vh-100">
      <CareGridHeader showGuestAuthLinks />

      <main className="container py-4 py-md-5 flex-grow-1">
        <div className="mb-4">
          <h1 className="h3 fw-bold text-dark mb-1">
            Browse Hospitals &amp; Track OPD Tokens
          </h1>
          <p className="text-secondary small mb-0">
            Guest view — no account required. Sign in or create a public account
            to save your preferred city.
          </p>
        </div>

        <OpdTokenTracker />

        <CityHospitalBrowser />
      </main>

      <footer className="bg-white border-top py-3 mt-auto">
        <div className="container d-flex flex-column flex-sm-row justify-content-between gap-2 small text-secondary">
          <span>CareGrid Public Directory</span>
          <span>Fictional simulation data · Confirm directly with hospitals</span>
        </div>
      </footer>
    </div>
  )
}

export default GuestHospitalsPage
