import HospitalCard from './HospitalCard.jsx'

function HospitalList({ hospitals = [] }) {
  return (
    <section aria-labelledby="hospitals-heading">
      <div className="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-3">
        <h2 id="hospitals-heading" className="h5 fw-bold mb-0">
          Hospitals ({hospitals.length})
        </h2>
        <span className="text-secondary small">
          Live bed capacity and average OPD wait times
        </span>
      </div>

      {hospitals.length === 0 ? (
        <div
          className="card border-0 shadow-sm p-4 text-center"
          role="status"
          aria-live="polite"
        >
          <p className="fw-semibold text-dark mb-1">No hospitals found</p>
          <p className="text-secondary small mb-0">
            There are no hospitals matching the current view right now.
          </p>
        </div>
      ) : (
        <div className="row g-3">
          {hospitals.map((hospital) => (
            <div key={hospital.id} className="col-12 col-md-6 col-lg-4">
              <HospitalCard hospital={hospital} />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export default HospitalList
