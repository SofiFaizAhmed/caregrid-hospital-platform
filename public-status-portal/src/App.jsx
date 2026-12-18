import Navbar from './components/Navbar.jsx'
import SummaryBar from './components/SummaryBar.jsx'
import TokenTracker from './components/TokenTracker.jsx'
import HospitalList from './components/HospitalList.jsx'
import Footer from './components/Footer.jsx'
import { cityAvailability, mockTokens } from './data/mockData.js'

function App() {
  const formattedUpdatedAt = new Date(
    cityAvailability.updatedAt
  ).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

  return (
    <div className="d-flex flex-column min-vh-100">
      <Navbar />

      <main className="container py-4 py-md-5 flex-grow-1">
        <div className="d-flex flex-column flex-md-row align-items-md-end justify-content-between gap-2 mb-4">
          <div>
            <h1 className="h3 fw-bold text-dark mb-1">
              Live City Hospital Availability
            </h1>
            <p className="text-secondary small mb-0">
              Anonymous real-time bed counts and estimated OPD wait times across
              participating hospitals.
            </p>
          </div>
          <p className="text-secondary small mb-0 flex-shrink-0">
            Last updated:{' '}
            <strong className="text-dark">{formattedUpdatedAt}</strong>
          </p>
        </div>

        <SummaryBar hospitals={cityAvailability.hospitals} />

        <TokenTracker tokens={mockTokens} />

        <HospitalList hospitals={cityAvailability.hospitals} />
      </main>

      <Footer />
    </div>
  )
}

export default App
