const FOOTER_META = {
  live: {
    badgeText: 'Live Bed & OPD Token Data',
    badgeClass:
      'bg-success-subtle text-success-emphasis border border-success-subtle',
    description:
      'Hospital bed counts refresh automatically every 15 seconds while this tab is visible, fetched live from the CareGrid Core API.',
  },
  loading: {
    badgeText: 'Connecting to CareGrid Core API',
    badgeClass:
      'bg-secondary-subtle text-secondary-emphasis border border-secondary-subtle',
    description:
      'Attempting to load hospital bed availability from the CareGrid Core API.',
  },
  stale: {
    badgeText: 'Stale Bed Snapshot',
    badgeClass:
      'bg-warning-subtle text-warning-emphasis border border-warning-subtle',
    description:
      'The latest refresh failed, so the last known live bed snapshot is displayed with its timestamps. Confirm directly with the hospital before traveling.',
  },
  offline: {
    badgeText: 'Live Bed Feed Unavailable',
    badgeClass:
      'bg-danger-subtle text-danger-emphasis border border-danger-subtle',
    description:
      'Live bed counts cannot be reached right now and sample data is never shown automatically. Please contact hospitals directly.',
  },
  demo: {
    badgeText: 'Simulation — Fictional Sample Data',
    badgeClass:
      'bg-primary-subtle text-primary-emphasis border border-primary-subtle',
    description:
      'Live polling is paused while viewing fictional sample bed data. OPD token lookup still queries the live API independently.',
  },
}

function Footer({ dataSource = 'loading' }) {
  const meta = FOOTER_META[dataSource] || FOOTER_META.loading

  return (
    <footer className="bg-white border-top mt-auto py-4">
      <div className="container">
        <div className="d-flex flex-column flex-md-row align-items-start align-items-md-center justify-content-between gap-3">
          <div>
            <span className={`badge rounded-pill mb-2 ${meta.badgeClass}`}>
              {meta.badgeText}
            </span>
            <p className="text-secondary small mb-0">
              {meta.description} Do not rely on this screen for medical
              emergencies.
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
