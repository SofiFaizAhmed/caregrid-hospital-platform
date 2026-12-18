function Footer() {
  return (
    <footer className="bg-white border-top mt-auto py-4">
      <div className="container">
        <div className="d-flex flex-column flex-md-row align-items-start align-items-md-center justify-content-between gap-3">
          <div>
            <span className="badge rounded-pill bg-warning-subtle text-warning-emphasis border border-warning-subtle mb-2">
              Simulated Hospital Data
            </span>
            <p className="text-secondary small mb-0">
              Bed counts and OPD queue wait times shown here are simulated for
              portal preview. Do not rely on this screen for medical emergencies.
            </p>
          </div>

          <p className="text-secondary small mb-0 text-md-end flex-shrink-0">
            CareGrid Operations Network
          </p>
        </div>
      </div>
    </footer>
  )
}

export default Footer
