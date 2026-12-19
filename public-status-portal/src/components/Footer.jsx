function Footer({ dataSource = 'fallback' }) {
  const isLive = dataSource === 'live'
  const isLoading = dataSource === 'loading'

  const badgeText = isLive
    ? 'Live Bed Data · Preview OPD Tokens'
    : isLoading
      ? 'Connecting to CareGrid Core API'
      : 'Offline Demo Data'

  const badgeClass = isLive
    ? 'bg-success-subtle text-success-emphasis border border-success-subtle'
    : isLoading
      ? 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle'
      : 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'

  const description = isLive
    ? 'Hospital bed counts are fetched live from the CareGrid Core API (PostgreSQL). OPD token tracking uses preview data until the real-time queue service is connected.'
    : isLoading
      ? 'Attempting to load real-time hospital bed availability from the CareGrid Core API.'
      : 'The CareGrid Core API is currently unreachable, so bed counts and OPD token lookups are displaying offline demo data.'

  return (
    <footer className="bg-white border-top mt-auto py-4">
      <div className="container">
        <div className="d-flex flex-column flex-md-row align-items-start align-items-md-center justify-content-between gap-3">
          <div>
            <span className={`badge rounded-pill mb-2 ${badgeClass}`}>
              {badgeText}
            </span>
            <p className="text-secondary small mb-0">
              {description} Do not rely on this screen for medical emergencies.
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
