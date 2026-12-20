function Footer({ dataSource = 'fallback' }) {
  const isLive = dataSource === 'live'
  const isLoading = dataSource === 'loading'

  const badgeText = isLive
    ? 'Live Bed & OPD Token Data'
    : isLoading
      ? 'Connecting to CareGrid Core API'
      : 'Offline Demo Bed Data'

  const badgeClass = isLive
    ? 'bg-success-subtle text-success-emphasis border border-success-subtle'
    : isLoading
      ? 'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle'
      : 'bg-warning-subtle text-warning-emphasis border border-warning-subtle'

  const description = isLive
    ? 'Hospital bed counts and OPD token status lookups are fetched live from the CareGrid Core API (PostgreSQL).'
    : isLoading
      ? 'Attempting to load real-time hospital bed availability from the CareGrid Core API.'
      : 'The CareGrid Core API is currently unreachable for bed counts, so offline demo bed data is shown. Live OPD token lookup reports unavailability honestly without mock fallback.'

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
