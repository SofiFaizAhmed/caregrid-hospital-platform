function Navbar() {
  return (
    <header id="top" className="bg-white border-bottom shadow-sm">
      <nav
        className="navbar container py-3"
        aria-label="CareGrid portal header"
      >
        <div className="d-flex flex-wrap align-items-center justify-content-between w-100 gap-2">
          <a
            href="#top"
            className="navbar-brand d-flex align-items-center gap-2 m-0 text-decoration-none"
          >
            <svg
              width="32"
              height="32"
              viewBox="0 0 32 32"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect width="32" height="32" rx="8" fill="#0d6efd" />
              <path
                d="M14 8H18V14H24V18H18V24H14V18H8V14H14V8Z"
                fill="#ffffff"
              />
            </svg>
            <span className="d-flex flex-column lh-sm">
              <span className="fw-bold text-dark fs-5">CareGrid</span>
              <span className="text-secondary small fw-normal">
                Public Status Portal
              </span>
            </span>
          </a>

          <div
            className="d-inline-flex align-items-center gap-2 px-3 py-1 rounded-pill bg-success-subtle text-success-emphasis border border-success-subtle small fw-semibold"
            role="status"
            aria-label="Portal feed status: Live Status"
          >
            <span className="status-dot bg-success" aria-hidden="true" />
            <span>Live Status</span>
          </div>
        </div>
      </nav>
    </header>
  )
}

export default Navbar
