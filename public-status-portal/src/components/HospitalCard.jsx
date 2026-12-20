import {
  formatPortalTimestamp,
  isHospitalPaused,
} from '../utils/bedFeed.js'
import {
  calculateOccupancyPct,
  deriveHospitalStatus,
  getOccupancyTier,
} from '../utils/bedStatus.js'

const STATUS_STYLES = {
  NORMAL: {
    label: 'Normal',
    badgeClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
  },
  HIGH_LOAD: {
    label: 'High Load',
    badgeClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
  },
  DIVERSION: {
    label: 'Diversion',
    badgeClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
  },
}

const UNKNOWN_STATUS = {
  label: 'Status Unknown',
  badgeClass:
    'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
}

const BED_ROWS = [
  { key: 'icu', label: 'ICU' },
  { key: 'hdu', label: 'HDU' },
  { key: 'general', label: 'General' },
]

const BED_TIER_STYLES = {
  NO_DATA: {
    pillClass:
      'bg-secondary-subtle text-secondary-emphasis border-secondary-subtle',
    stateText: 'N/A',
  },
  DIVERSION: {
    pillClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
    stateText: 'Critical',
  },
  HIGH_LOAD: {
    pillClass: 'bg-warning-subtle text-warning-emphasis border-warning-subtle',
    stateText: 'Limited',
  },
  NORMAL: {
    pillClass: 'bg-success-subtle text-success-emphasis border-success-subtle',
    stateText: 'Open',
  },
}

function getBedRowStyle(available, total) {
  if (total <= 0) {
    return BED_TIER_STYLES.NO_DATA
  }

  if (available <= 0) {
    return {
      pillClass: 'bg-danger-subtle text-danger-emphasis border-danger-subtle',
      stateText: 'Full',
    }
  }

  const occupancyPct = calculateOccupancyPct(available, total)
  const tier = getOccupancyTier(occupancyPct, total)
  return BED_TIER_STYLES[tier]
}

const DEFAULT_PAUSE_NOTICE =
  'Availability temporarily paused — please contact the hospital directly to confirm.'

function HospitalCard({ hospital, serverUpdatedAt = null, isStale = false }) {
  const {
    name,
    area,
    distanceKm,
    emergencyPhone,
    beds,
    avgOpdWaitMins,
    status,
    publicNotice,
    publicPausedAt,
    lastUpdated,
  } = hospital

  const isPaused = isHospitalPaused(hospital)
  const telHref = `tel:${String(emergencyPhone ?? '').replace(/[^\d+]/g, '')}`

  if (isPaused) {
    const pausedTime = formatPortalTimestamp(publicPausedAt)

    return (
      <article
        className="card shadow-sm h-100 border border-warning-subtle"
        aria-label={`${name}, availability paused${isStale ? ', stale snapshot' : ''}`}
      >
        <div className="card-body d-flex flex-column gap-3">
          <div className="d-flex align-items-start justify-content-between gap-2">
            <div>
              <h3 className="h6 fw-bold text-dark mb-1">{name}</h3>
              <p className="text-secondary small mb-0">
                {area} &middot; {distanceKm} km away
              </p>
            </div>
            <div className="d-flex flex-column align-items-end gap-1 flex-shrink-0">
              <span className="badge rounded-pill border bg-warning-subtle text-warning-emphasis border-warning-subtle">
                Availability Paused
              </span>
              {isStale && (
                <span className="badge rounded-pill border bg-secondary-subtle text-secondary-emphasis border-secondary-subtle">
                  Stale
                </span>
              )}
            </div>
          </div>

          <div
            className="alert alert-warning mb-0 py-2 px-3 small"
            role="status"
          >
            <p className="mb-0">{publicNotice || DEFAULT_PAUSE_NOTICE}</p>
            {pausedTime && (
              <p className="text-secondary mb-0 mt-1">
                Paused at {pausedTime}
              </p>
            )}
          </div>

          <div className="mt-auto pt-2 border-top d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span className="small text-secondary">
              Call hospital directly to confirm beds
            </span>
            <a
              href={telHref}
              className="btn btn-sm btn-outline-primary fw-semibold"
              aria-label={`Call emergency desk for ${name} at ${emergencyPhone}`}
            >
              {emergencyPhone}
            </a>
          </div>
        </div>
      </article>
    )
  }

  const effectiveStatus = STATUS_STYLES[status]
    ? status
    : deriveHospitalStatus(beds?.icu)
  const statusMeta = STATUS_STYLES[effectiveStatus] ?? UNKNOWN_STATUS
  const icuAvailable = Number(beds?.icu?.available ?? 0)
  const isIcuFull = icuAvailable === 0
  const formattedHospitalTime = formatPortalTimestamp(lastUpdated)
  const formattedSnapshotTime = formatPortalTimestamp(serverUpdatedAt)

  const borderClass = isStale
    ? 'border border-warning-subtle'
    : isIcuFull
      ? 'border border-danger-subtle'
      : 'border-0'

  return (
    <article
      className={`card shadow-sm h-100 ${borderClass}`}
      aria-label={`${name}, status ${statusMeta.label}${isStale ? ', stale snapshot' : ''}`}
    >
      <div className="card-body d-flex flex-column gap-3">
        <div className="d-flex align-items-start justify-content-between gap-2">
          <div>
            <h3 className="h6 fw-bold text-dark mb-1">{name}</h3>
            <p className="text-secondary small mb-0">
              {area} &middot; {distanceKm} km away
            </p>
          </div>
          <div className="d-flex flex-column align-items-end gap-1 flex-shrink-0">
            <span className={`badge rounded-pill border ${statusMeta.badgeClass}`}>
              {statusMeta.label}
            </span>
            {isStale && (
              <span className="badge rounded-pill border bg-warning-subtle text-warning-emphasis border-warning-subtle">
                Stale
              </span>
            )}
          </div>
        </div>

        <ul className="list-unstyled d-flex flex-column gap-2 mb-0">
          {BED_ROWS.map(({ key, label }) => {
            const available = Number(beds?.[key]?.available ?? 0)
            const total = Number(beds?.[key]?.total ?? 0)
            const rowStyle = getBedRowStyle(available, total)
            const highlightIcuZero = key === 'icu' && available === 0

            return (
              <li
                key={key}
                className={`d-flex align-items-center justify-content-between px-3 py-2 rounded-2 border ${
                  highlightIcuZero
                    ? 'bg-danger-subtle border-danger-subtle'
                    : 'bg-light border-light-subtle'
                }`}
              >
                <span
                  className={`small fw-semibold ${
                    highlightIcuZero ? 'text-danger-emphasis' : 'text-dark'
                  }`}
                >
                  {label}
                </span>

                <div className="d-flex align-items-center gap-2">
                  <span
                    className={`small fw-bold ${
                      highlightIcuZero ? 'text-danger-emphasis' : 'text-dark'
                    }`}
                  >
                    {available} / {total}
                  </span>
                  <span
                    className={`badge rounded-pill border ${rowStyle.pillClass}`}
                  >
                    {rowStyle.stateText}
                  </span>
                </div>
              </li>
            )
          })}
        </ul>

        <div className="mt-auto pt-2 border-top d-flex flex-column gap-2">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span className="small text-secondary">
              Avg OPD wait:{' '}
              <strong className="text-dark">{avgOpdWaitMins} mins</strong>
            </span>

            <a
              href={telHref}
              className="btn btn-sm btn-outline-primary fw-semibold"
              aria-label={`Call emergency desk for ${name} at ${emergencyPhone}`}
            >
              {emergencyPhone}
            </a>
          </div>

          {formattedHospitalTime ? (
            <p className="small text-secondary mb-0">
              Hospital updated:{' '}
              <span className="text-dark">{formattedHospitalTime}</span>
            </p>
          ) : formattedSnapshotTime ? (
            <p className="small text-secondary mb-0">
              Server snapshot:{' '}
              <span className="text-dark">{formattedSnapshotTime}</span>
            </p>
          ) : null}
        </div>
      </div>
    </article>
  )
}

export default HospitalCard
