function App() {
  return (
    <main className="container py-5">
      <div className="row justify-content-center">
        <div className="col-12 col-md-10 col-lg-8">
          <section
            className="card border-0 shadow-sm p-4 p-md-5"
            aria-labelledby="portal-heading"
          >
            <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
              <span className="badge text-bg-primary">SIH1620</span>
              <span className="badge text-bg-success">Step 1 Ready</span>
            </div>

            <h1 id="portal-heading" className="h2 fw-bold mb-3">
              CareGrid Public Status Portal
            </h1>

            <p className="text-secondary mb-4">
              Real-time hospital bed availability and anonymous OPD queue tracking
              portal. This starter screen confirms that React, Vite, and
              Bootstrap 5 are connected and rendering properly.
            </p>

            <div className="alert alert-info mb-0" role="status">
              <strong>Next milestone:</strong> Add the portal navigation bar,
              simulated-data footer, and mock hospital dataset in Step 2.
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}

export default App
