import Navbar from './components/Navbar.jsx'
import Footer from './components/Footer.jsx'
import { cityAvailability, mockTokens } from './data/mockData.js'

function App() {
  const hospitalCount = cityAvailability.hospitals.length
  const tokenCount = mockTokens.length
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
        <section
          className="card border-0 shadow-sm p-4 p-md-5"
          aria-labelledby="portal-heading"
        >
          <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
            <span className="badge text-bg-primary">CareGrid Network</span>
            <span className="badge text-bg-secondary">Public Portal</span>
          </div>

          <h1 id="portal-heading" className="h2 fw-bold mb-3">
            City Hospital Availability
          </h1>

          <p className="text-secondary mb-4">
            Connected to the simulated CareGrid data feed ({hospitalCount}{' '}
            hospitals and {tokenCount} sample anonymous OPD tokens loaded).
            City-wide bed summary KPIs will be added next in Step 3.
          </p>

          <p className="small text-secondary mb-0">
            Last snapshot: <strong>{formattedUpdatedAt}</strong>
          </p>
        </section>
      </main>

      <Footer />
    </div>
  )
}

export default App
