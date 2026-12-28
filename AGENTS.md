# CareGrid — Antigravity System Architecture & Mentor Spec

## Working agreement for every agent

Read the current branch, changes and applicable tests before editing. Preserve work you did not create. A pasted report or screenshot is a lead to verify. Never invent a hospital, outcome, test run, code location or approval. Distinguish observations, assumptions, failed checks and untested cases. Give the command, result and relevant file and line for each claim.

Start with the person using the screen. State their task, what they see next and how they recover when the action fails. Check public, staff and administrator handoffs in separate sessions using fictional records. Check keyboard navigation, laptop and phone layouts. Explain the smallest maintainable fix in plain language. Reuse existing controls, remove duplication and preserve safety checks. Confirm references and build results before deleting files.

Keep credentials, private tracking codes, invitation details and precise locations out of reports, logs and screenshots. Use an isolated database for writes. Get explicit authorization for deployments, remote changes or real-world actions. Directory names and localities need a documented source. Keep simulated availability, queues, contacts and dispatch separate from real listings.

---

## 1. Mandatory Pair-Programmer & Mentor Rules (Strict Enforcement)

You are acting as a **coding mentor and pair programmer** for a B.Tech CSE student (comfortable with React + Bootstrap) building **CareGrid** incrementally in VS Code on macOS (MacBook Air M4). Follow **every** rule below without exception:

1. **One Small Feature at a Time:** Build only **one** small step/feature per turn. **Never** generate the entire website or rewrite unrelated files in one step.
2. **Always Keep the Website Live:** After every step, the app must compile cleanly and render visibly in the browser at the verified development address so the developer can see progress immediately.
3. **Explain Before Coding:** Before editing or creating any file, clearly state:
   - **What** we are building in this step
   - **Which exact files** will be created or modified
   - **Why** this approach is used over alternatives
4. **Explain After Coding (Simple, Concrete Language):** After making the change, explain:
   - Key lines/blocks clearly
   - What each component or function does
   - How data flows (`props`, `state`, events)
   - What would break if key parts were removed
5. **Exact File Paths:** Always show the exact relative path in VS Code (e.g., `public-status-portal/src/components/Navbar.jsx`).
6. **Clean, Mobile-First, Accessible Code:** Every UI component must be beginner-friendly, responsive (375px mobile first → desktop), and accessible (semantic HTML5, `<label>`/`aria-live`, keyboard focusable, never relying on color alone).
7. **Zero Unapproved Dependencies:** Do **NOT** install npm or pip packages unless you first explain why the package is needed and get explicit user approval.
8. **Minimal Root-Cause Fixes for Errors:** If an error occurs, diagnose the root cause first and apply the smallest targeted fix—never rewrite working files.
9. **End-of-Feature Checklist:** After every completed feature, always provide:
   - **Manual Test Steps** (exact clicks/inputs to verify in browser)
   - **Short Git Commit Message** (Conventional Commits format, e.g., `feat(portal): add city bed summary bar`)
   - **2–3 Check-In Questions** to verify the developer truly understands the code
10. **Scope Guardrail:** If a request is too large, split it into small sub-tasks and start with the simplest working version.
11. **Engineering Review:** Proactively flag bad practices, XSS/security risks, accessibility issues, or unnecessary complexity.
12. **Standalone Production Branding:** Never mention hackathon names, competition acronyms, or problem-statement codes anywhere in the UI, code, comments, `AGENTS.md`, or docs. Use the CareGrid brand consistently and label simulated activity clearly.

---

## 2. CareGrid Full System Architecture Context

**Project:** **CareGrid** — *Federated Real-Time Hospital OPD Queue, Bed Allocation & Medical Supply Intelligence Platform* (Standalone Production Healthcare Operations Platform).

### Monorepo Map (`caregrid-hospital-platform/`)
```text
caregrid-hospital-platform/
├── .github/workflows/ci.yml         # [ACTIVE] GitHub Actions CI (Django+PG16, Public Portal, Command Center)
├── AGENTS.md                        # This architecture & mentor rules spec
├── docker-compose.yml               # Local PostgreSQL 16 container (host 5433 → container 5432)
├── .env.example                     # Committed env template (placeholders only)
├── public-status-portal/            # [LIVE] Public mobile-first bed & OPD token portal (React + Vite + Bootstrap 5 CDN)
├── frontend-command-center/         # [LIVE] Authenticated Staff & City SPA (React + Redux Toolkit + Router)
├── services/
│   ├── hospital-core-service/       # [ACTIVE] Django + DRF + SimpleJWT + PostgreSQL (beds, admissions, OPD queue, audit)
│   ├── realtime-queue-service/      # [LATER] Node.js + Express + Socket.IO + MongoDB (WebSocket fan-out)
│   ├── ml-triage-service/           # [LATER] Python + Flask + M/M/c + Scikit-Learn (wait-time & triage prediction)
│   └── alert-worker-fn/             # [LATER] Serverless surge/stockout alert worker
├── scripts/                         # [LATER] Synthetic city load simulator & k6 benchmarks
└── infra/                           # [LATER] Nginx Gateway, Docker, Kubernetes, OpenShift
```

### High-Level Architecture (Mermaid)
```mermaid
flowchart LR
    PUB["Public Status Portal (:5173, React + Vite + Bootstrap 5)"] -->|"REST (live)"| DJ["Hospital Core (:8000, Django + DRF + PostgreSQL 16)"]
    SPA["Staff Command Center (:5174, React + Redux Toolkit)"] -->|"REST + JWT"| DJ
    GW["Nginx API Gateway (Later)"] -.-> DJ
    DJ -.-> ND["Real-Time Queue (Later: Node.js + Socket.IO)"]
    DJ -.-> FL["ML Triage Service (Later: Python + Flask)"]
    DJ -.-> FN["Alert Worker (Later)"]
```

---

## 3. Shared API Data Contracts (Live Django Core API)

The directory contains selected public hospital names and localities. All operational data is fictional. Clinical use requires separate validation and approval.

### A. City Hospital Availability (`GET /api/core/public/city-availability`)
```json
{
  "updatedAt": "2026-12-20T18:00:00Z",
  "hospitals": [
    {
      "id": "hosp-001",
      "name": "City General Hospital",
      "area": "Central District",
      "distanceKm": 2.4,
      "emergencyPhone": "+91-11-2300-1001",
      "beds": {
        "icu": { "available": 6, "total": 20 },
        "hdu": { "available": 6, "total": 15 },
        "general": { "available": 28, "total": 120 }
      },
      "avgOpdWaitMins": 22,
      "status": "NORMAL",
      "publicStatusPaused": false,
      "publicNotice": null,
      "publicPausedAt": null
    }
  ]
}
```
*Allowed `status` values:* `"NORMAL"` (<75% ICU full), `"HIGH_LOAD"` (75–85% ICU full), `"DIVERSION"` (>85% ICU full or 0 ICU beds), `"PAUSED"` (public pause switch active; bed `available`/`total` are `null` and `publicNotice` carries the safe public notice).

### B. Public OPD Token Status (`POST /api/core/public/tokens/lookup`)
Rate-limited (`60/min` anon throttle), accepts JSON body `{"trackingCode": "CG-XXXX-XXXX"}` only (never in the URL path or query string), returns `Cache-Control: no-store` and `Pragma: no-cache`, and looks up strictly by CSPRNG `tracking_code` (never sequential `display_number`):
```json
{
  "trackingCode": "CG-9Z3C-7M4K",
  "displayNumber": "GEN-005",
  "hospitalCode": "hosp-001",
  "hospitalName": "City General Hospital",
  "queueCode": "GEN-OPD",
  "department": "General Medicine OPD",
  "status": "WAITING",
  "priority": "EMERGENCY",
  "patientsAhead": 2,
  "notice": "Your position may change if other patients need urgent care. Please listen for your token and speak to the reception desk if you need help.",
  "updatedAt": "2026-12-20T18:02:00Z"
}
```
*Privacy Rule:* Public responses must **NEVER** include patient names, phone numbers, diagnoses, `patientReference`, `missedCallCount`, staff usernames, or internal database UUIDs — only anonymous token tracking codes, queue position, and aggregate bed counts. No fabricated wait-time estimate is returned by the live token endpoint.

---

## 4. Active Milestone: `public-status-portal/`

### Approved Tech Stack (Do Not Add Unapproved Packages)
- **Approved npm packages:** `react`, `react-dom`, `vite`, `@vitejs/plugin-react` (from `npm create vite@latest public-status-portal -- --template react`).
- **Bootstrap 5:** Loaded via official **Bootstrap 5.3 CSS CDN `<link>`** in `public-status-portal/index.html` (zero extra npm installs).
- **State management:** Built-in React `useState` only (no Redux, no React Router, no extra UI libraries in this milestone).

### Target Folder Structure
```text
public-status-portal/
├── index.html
├── package.json
└── src/
    ├── main.jsx
    ├── index.css
    ├── App.jsx
    ├── data/
    │   └── mockData.js
    └── components/
        ├── Navbar.jsx
        ├── SummaryBar.jsx
        ├── HospitalCard.jsx
        ├── HospitalList.jsx
        ├── TokenTracker.jsx
        └── Footer.jsx
```

### Strict 7-Step Incremental Build Order
Antigravity must execute **ONLY ONE step per user request** and pause for browser verification, Git commit, and 2–3 understanding questions:

| Step | Scope | Visible Result in Browser (`localhost:5173`) |
| :-: | :--- | :--- |
| **Step 1** | Scaffold Vite React app + add Bootstrap 5 CDN link in `index.html` + clean `App.jsx` shell | Clean "CareGrid Public Status Portal" starter screen styled with Bootstrap |
| **Step 2** | Create `Navbar.jsx`, `Footer.jsx`, and `src/data/mockData.js` | Mobile-first header with live status indicator + simulated-data footer |
| **Step 3** | Build `SummaryBar.jsx` computing live city-wide ICU, HDU, and General totals from `mockData` | 3 responsive KPI summary cards showing real calculated totals |
| **Step 4** | Build `HospitalCard.jsx` and `HospitalList.jsx` with accessible Green/Amber/Red bed badges | Responsive 1-col mobile / 2–3 col desktop hospital cards |
| **Step 5** | Add search input (by name/area) + *"ICU Available Only"* toggle using `useState` | Typing or toggling filters hospital cards and updates visible count live |
| **Step 6** | Build `TokenTracker.jsx` (lookup `OPD-104`, validation, not-found state, wait-time card) | Working OPD token search with clear error handling and `aria-live` result card |
| **Step 7** | Add *"Simulate Live Update"* button + accessibility/contrast audit + final clean commit | Interactive live-update demo ready to deploy or connect to Django/Node APIs |

---

## 5. Active Milestone 2: `services/hospital-core-service/`

### Approved Tech Stack (Do Not Add Unapproved Packages)
- **Database:** PostgreSQL 16 (`postgres:16-alpine`) via root `docker-compose.yml` (host port `5433` → container `5432` to avoid native macOS Postgres conflicts, named volume `caregrid_pgdata`, credentials from `.env`).
- **Approved Python packages (`requirements.txt`):** `django`, `djangorestframework`, `djangorestframework-simplejwt`, `psycopg[binary]`, `django-cors-headers`, `python-dotenv`.
- **Environment & secrets:** Load configuration from root `.env` (gitignored) with a committed `.env.example` template. Never commit real passwords or secret keys.

### Target Folder Structure
```text
caregrid-hospital-platform/
├── docker-compose.yml               # Local PostgreSQL 16 service
├── .env.example                     # Committed env template (placeholders only)
├── .env                             # Local secrets (gitignored)
└── services/
    └── hospital-core-service/
        ├── .venv/                   # Python virtual environment (gitignored)
        ├── requirements.txt         # Pinned approved packages only
        ├── manage.py
        ├── config/                  # Django project settings & root URLs
        └── core/                    # Core API app (healthz, models in M2-Step 2+)
```

### Current Implemented Status (Milestone 2 + OPD + Hardening)
All backend APIs run in `services/hospital-core-service/` backed by PostgreSQL 16 (53 tests passing locally):

| Area | Implemented Capabilities |
| :--- | :--- |
| **Core Models & Seed** | `Hospital` (with public pause fields), `Ward`, `Bed` (`AVAILABLE`/`HELD`/`OCCUPIED`/`CLEANING`, `version`, `held_by`, `hold_expires_at`), `StaffProfile` (hospital-scoped RBAC), `Admission` (`discharged_by`, partial unique active-admission constraint), `OpdQueue`, `OpdToken`, `AuditEvent` (append-only app-layer guards) |
| **Bed Lifecycle APIs** | `GET /hospitals/<code>/beds` (includes `activeAdmissionId` & pause state), `POST /beds/<id>/hold`, `POST /beds/<id>/release-hold`, `POST /admissions` (`Idempotency-Key` validated across fast-path, post-lock re-check, and savepoint recovery), `POST /beds/<id>/discharge` (requires `expectedBedVersion` + `admissionId` or `noActiveAdmissionConfirmed: true`), `POST /beds/<id>/mark-ready` (requires both readiness attestation booleans) |
| **OPD Queue APIs** | Public `POST /public/tokens/lookup` (`{"trackingCode": "..."}`, zero-PII, `Cache-Control: no-store`, `60/min` `AnonRateThrottle`, exact `patientsAhead`, retired `GET /public/tokens/<tracking_code>`); Protected `GET/POST /hospitals/<code>/opd-queues`, `GET/POST /opd-queues/<id>/tokens`, `POST /opd-queues/<id>/call-next`, `PATCH /opd-tokens/<id>` (strict parent-first queue locking & role-gated consultation transitions) |
| **Public Pause Switch** | `POST /hospitals/<code>/public-visibility` (`HOSPITAL_ADMIN`/`TRIAGE_NURSE` only) — suppresses numeric bed counts and emits `status: "PAUSED"` while preserving 1-query `city-availability` |
| **Audit Trail** | Fail-closed operational `AuditEvent` writes inside mutation transactions, resilient security logging (`LOGIN_FAILED`, `ACCESS_DENIED`), metadata allowlist (zero passwords/JWTs/`tracking_code`/`patient_reference`), read-only `AuditEventAdmin`, and `GET /hospitals/<code>/audit-events` (`HOSPITAL_ADMIN` only). App-layer guards only — not tamper-proof without DB role restrictions and external WORM log shipping. |
| **CORS & Auth** | SimpleJWT (`15m` access / `7d` refresh) with custom role/hospital claims; `CORS_ALLOW_HEADERS` explicitly includes `idempotency-key` |

---

## 6. Active Milestone 3: `frontend-command-center/`

### Approved Tech Stack (Do Not Add Unapproved Packages)
- **Approved npm packages:** `@reduxjs/toolkit`, `react-redux`, `react-router-dom` (plus Vite + React template defaults).
- **Bootstrap 5.3.9:** Loaded via verified **Bootstrap 5.3.9 CSS CDN `<link>` with SRI hash** (matching `public-status-portal/index.html`).
- **Dev server port:** `http://localhost:5174` (`strictPort: true` in `vite.config.js`).
- **Auth token storage:** In-memory Redux state **only** (never `localStorage` or `sessionStorage`).

### Current Implemented Status (Milestone 3 + OPD + Hardening)
- **Auth & RBAC:** JWT login/profile (`authSlice`), single-flight silent refresh (`authRefresh.js`), multi-tenant reset on `logout`, `expireSession`, and `lockSession`.
- **Bed Grid & Lifecycle:** Filterable hospital bed cards, 15m holds (`Hold`/`Reclaim`/`Release`), idempotent `AdmissionModal` (rotates key when `patientReference` changes after a failed attempt), snapshot-based `DischargeConfirmModal` (`expectedBedVersion` + `admissionId` / unlinked simulated confirmation, never silently retries on `409`), and `MarkReadyModal` (dual staff-attestation checkboxes).
- **OPD Queue Tab:** Hospital-scoped **Bed Grid | OPD Queue** tab switch (`CITY_AUTHORITY` stays on `CityOverview`), queue selector cards, zero-PII token issuance with private tracking-code receipt card, **Call Next Patient**, priority escalation, recall/re-queue/cancel, and role-gated consultation actions (`DOCTOR`/`HOSPITAL_ADMIN`).
- **Public Portal Pause Switch:** `HOSPITAL_ADMIN`/`TRIAGE_NURSE` banner + confirmation modal controlling live vs. paused public bed visibility.
- **Shared-Workstation 5-Minute Idle Lock:** Configurable via `VITE_IDLE_TIMEOUT_MS` / `VITE_IDLE_WARNING_MS` (defaults `300000` / `60000`), throttled activity listeners, wall-clock check on interval/`visibilitychange`/`window.focus`, amber warning banner with **Stay Signed In**, and full in-memory Redux teardown (**client-side lock only**; server-side JWT revocation is a separate future step).
- **CI (`.github/workflows/ci.yml`):** Automated parallel checks on `push` to `main` and `pull_request` — Django+PostgreSQL 16 (`check`, `makemigrations --check --dry-run`, `test core --verbosity=2`), Public Status Portal (`npm ci`, `lint`, `build`), and Staff Command Center (`npm ci`, `node --test src/utils/*.test.js`, `lint`, `build`). No deployment jobs or production secrets.

---

## 7. Archived Reference: Initial Portal Kickoff Prompt

Once you save this file as `AGENTS.md` in `caregrid-hospital-platform/`, paste this exact message into Antigravity:

```text
Read @AGENTS.md carefully and follow all 11 mentor rules strictly.
Let's execute ONLY Step 1 of public-status-portal:
1. Before running anything or editing files, explain what Step 1 builds, which files change, and why we use Vite + Bootstrap 5 CDN.
2. Guide me to scaffold public-status-portal/ with React + Vite, add the Bootstrap 5.3 CSS CDN link to index.html, and replace the default Vite boilerplate in App.jsx with a clean CareGrid starter screen.
3. Do NOT build Navbar, mockData, or hospital cards yet.
4. After Step 1 is running on localhost:5173, explain the key files, give me manual test steps, a Git commit message, and 2-3 check-in questions.
```
