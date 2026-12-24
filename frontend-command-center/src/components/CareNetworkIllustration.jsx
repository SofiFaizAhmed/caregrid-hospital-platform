function CareNetworkIllustration() {
  return (
    <svg
      viewBox="0 0 420 260"
      className="w-100 h-auto"
      role="img"
      aria-hidden="true"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id="cg-sky" x1="0" y1="0" x2="420" y2="260" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1D63D0" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#61D9C9" stopOpacity="0.28" />
        </linearGradient>
        <linearGradient id="cg-building" x1="150" y1="60" x2="270" y2="225" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#E6F2FF" stopOpacity="0.96" />
        </linearGradient>
      </defs>

      {/* Soft backdrop panel */}
      <rect x="8" y="8" width="404" height="244" rx="22" fill="url(#cg-sky)" stroke="#FFFFFF" strokeOpacity="0.35" />

      {/* Network link curves */}
      <path d="M84 96C116 96 130 120 156 126" stroke="#61D9C9" strokeWidth="2.5" strokeDasharray="5 5" />
      <path d="M336 86C304 86 290 116 264 126" stroke="#90BDFF" strokeWidth="2.5" strokeDasharray="5 5" />
      <path d="M92 192C122 192 136 176 156 170" stroke="#90BDFF" strokeWidth="2.5" strokeDasharray="5 5" />
      <path d="M328 190C298 190 284 176 264 170" stroke="#61D9C9" strokeWidth="2.5" strokeDasharray="5 5" />

      {/* Hospital side wings */}
      <rect x="122" y="128" width="40" height="92" rx="6" fill="#DCEBFF" fillOpacity="0.92" />
      <rect x="258" y="128" width="40" height="92" rx="6" fill="#D4F4EF" fillOpacity="0.92" />

      {/* Central hospital building */}
      <rect x="156" y="66" width="108" height="154" rx="10" fill="url(#cg-building)" />
      <rect x="180" y="48" width="60" height="22" rx="6" fill="#07857A" />

      {/* Medical cross */}
      <rect x="206" y="53" width="8" height="12" rx="2" fill="#FFFFFF" />
      <rect x="202" y="57" width="16" height="4" rx="2" fill="#FFFFFF" />

      {/* Central building windows */}
      <g fill="#1757BC" fillOpacity="0.22">
        <rect x="172" y="88" width="20" height="16" rx="3" />
        <rect x="200" y="88" width="20" height="16" rx="3" />
        <rect x="228" y="88" width="20" height="16" rx="3" />
        <rect x="172" y="114" width="20" height="16" rx="3" />
        <rect x="200" y="114" width="20" height="16" rx="3" />
        <rect x="228" y="114" width="20" height="16" rx="3" />
        <rect x="172" y="140" width="20" height="16" rx="3" />
        <rect x="200" y="140" width="20" height="16" rx="3" />
        <rect x="228" y="140" width="20" height="16" rx="3" />
      </g>

      {/* Side wing windows */}
      <g fill="#07857A" fillOpacity="0.24">
        <rect x="132" y="144" width="20" height="10" rx="2" />
        <rect x="132" y="164" width="20" height="10" rx="2" />
        <rect x="132" y="184" width="20" height="10" rx="2" />
        <rect x="268" y="144" width="20" height="10" rx="2" />
        <rect x="268" y="164" width="20" height="10" rx="2" />
        <rect x="268" y="184" width="20" height="10" rx="2" />
      </g>

      {/* Entrance */}
      <rect x="192" y="176" width="36" height="44" rx="6" fill="#1757BC" />
      <rect x="208" y="176" width="4" height="44" fill="#FFFFFF" fillOpacity="0.45" />

      {/* Ground line */}
      <rect x="64" y="218" width="292" height="5" rx="2.5" fill="#FFFFFF" fillOpacity="0.55" />

      {/* Floating care-network nodes */}
      {/* Top-left: live bed pulse */}
      <g transform="translate(36, 66)">
        <rect width="58" height="50" rx="12" fill="#FFFFFF" fillOpacity="0.95" />
        <rect x="12" y="20" width="34" height="14" rx="4" fill="#1757BC" fillOpacity="0.18" />
        <rect x="12" y="26" width="34" height="8" rx="3" fill="#1757BC" />
        <circle cx="20" cy="19" r="4" fill="#07857A" />
      </g>

      {/* Top-right: queue token */}
      <g transform="translate(326, 58)">
        <rect width="58" height="50" rx="12" fill="#FFFFFF" fillOpacity="0.95" />
        <rect x="13" y="15" width="32" height="6" rx="3" fill="#07857A" />
        <rect x="13" y="26" width="22" height="5" rx="2.5" fill="#1757BC" fillOpacity="0.35" />
        <circle cx="43" cy="28.5" r="4" fill="#61D9C9" />
      </g>

      {/* Bottom-left: location pin */}
      <g transform="translate(42, 162)">
        <rect width="56" height="46" rx="12" fill="#FFFFFF" fillOpacity="0.95" />
        <path
          d="M28 11C22.5 11 18 15.3 18 20.6C18 27.5 28 35 28 35C28 35 38 27.5 38 20.6C38 15.3 33.5 11 28 11Z"
          fill="#1757BC"
        />
        <circle cx="28" cy="20.5" r="4" fill="#FFFFFF" />
      </g>

      {/* Bottom-right: shield check */}
      <g transform="translate(322, 162)">
        <rect width="56" height="46" rx="12" fill="#FFFFFF" fillOpacity="0.95" />
        <path
          d="M28 10L39 14.5V22.5C39 29.2 34.2 34.3 28 36.2C21.8 34.3 17 29.2 17 22.5V14.5L28 10Z"
          fill="#07857A"
        />
        <path
          d="M23.5 23L26.8 26.2L33 19.6"
          stroke="#FFFFFF"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  )
}

export default CareNetworkIllustration
