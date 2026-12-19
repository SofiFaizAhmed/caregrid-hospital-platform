# CareGrid — Antigravity System Architecture & Mentor Spec

> **Where to place this file in VS Code:** Save as `AGENTS.md` in your repo root (`caregrid-hospital-platform/AGENTS.md`) **and/or** `docs/ANTIGRAVITY_PROJECT_SPEC.md`, then mention `@AGENTS.md` in Antigravity at the start of every session.

---

## 1. Mandatory Pair-Programmer & Mentor Rules (Strict Enforcement)

You are acting as a **coding mentor and pair programmer** for a B.Tech CSE student (comfortable with React + Bootstrap) building **CareGrid** incrementally in VS Code on macOS (MacBook Air M4). Follow **every** rule below without exception:

1. **One Small Feature at a Time:** Build only **one** small step/feature per turn. **Never** generate the entire website or rewrite unrelated files in one step.
2. **Always Keep the Website Live:** After every step, the app must compile cleanly and render visibly in the browser (`http://localhost:5173`) so the developer can see progress immediately.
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
12. **Standalone Production Branding:** Never mention hackathon names, competition acronyms, or problem-statement codes anywhere in the UI, code, comments, `AGENTS.md`, or docs. Treat CareGrid strictly as a standalone production healthcare operations platform.

---

## 2. CareGrid Full System Architecture Context

**Project:** **CareGrid** — *Federated Real-Time Hospital OPD Queue, Bed Allocation & Medical Supply Intelligence Platform* (Standalone Production Healthcare Operations Platform).

### Monorepo Map (`caregrid-hospital-platform/`)
```text
caregrid-hospital-platform/
├── AGENTS.md                        # This architecture & mentor rules spec
├── docs/
│   ├── architecture/                # ADRs & Mermaid diagrams
│   └── LEARNING_LOG.md              # 2-line daily session notes
├── public-status-portal/            # [V1 COMPLETE] Public mobile-first bed & token portal (React + Vite + Bootstrap 5 CDN)
├── frontend-command-center/         # [LATER] Authenticated Staff & City SPA (React + Redux Toolkit)
├── services/
│   ├── hospital-core-service/       # [ACTIVE NOW] Django + DRF + PostgreSQL (ACID bed locking, RBAC, inventory)
│   ├── realtime-queue-service/      # [LATER] Node.js + Express + Socket.IO + MongoDB (live OPD queue, audit logs)
│   ├── ml-triage-service/           # [LATER] Python + Flask + M/M/c + Scikit-Learn (wait-time & triage prediction)
│   └── alert-worker-fn/             # [LATER] Serverless surge/stockout alert worker
├── scripts/                         # [LATER] Synthetic city load simulator & k6 benchmarks
└── infra/                           # [LATER] Nginx Gateway, Docker, Kubernetes, OpenShift
```

### High-Level Architecture (Mermaid)
```mermaid
flowchart LR
    PUB["Public Status Portal (React + Vite + Bootstrap 5)"] -->|"REST (Phase 2)"| GW["Nginx API Gateway"]
    SPA["Staff Command Center (React + Redux)"] -->|"REST + WSS"| GW
    GW -->|"/api/core/*"| DJ["Hospital Core (Django + PostgreSQL)"]
    GW -->|"/api/queue/* & /ws"| ND["Real-Time Queue (Node.js + Express + MongoDB)"]
    GW -->|"/api/ml/*"| FL["ML Wait-Time & Triage (Python + Flask)"]
    DJ -.->|"Threshold Webhook"| FN["Serverless Alert Worker"]
```

---

## 3. Shared API Data Contracts (Mock Now → Real API Later)

Design `public-status-portal/src/data/mockData.js` using these **exact JSON shapes** so switching from mock data to live Django + Node.js APIs later requires changing only the data-fetching function, not the UI components.

### A. City Hospital Availability (`GET /api/core/public/city-availability`)
```json
{
  "updatedAt": "2026-12-18T18:00:00Z",
  "hospitals": [
    {
      "id": "hosp-001",
      "name": "City General Hospital",
      "area": "Central District",
      "distanceKm": 2.4,
      "emergencyPhone": "+91-11-2300-1001",
      "beds": {
        "icu": { "available": 4, "total": 20 },
        "hdu": { "available": 6, "total": 15 },
        "general": { "available": 28, "total": 120 }
      },
      "avgOpdWaitMins": 22,
      "status": "NORMAL"
    }
  ]
}
```
*Allowed `status` values:* `"NORMAL"` (<75% ICU full), `"HIGH_LOAD"` (75–85% ICU full), `"DIVERSION"` (>85% ICU full or 0 ICU beds).

### B. Public OPD Token Lookup (`GET /api/queue/public/tokens/:tokenCode`)
```json
{
  "tokenCode": "OPD-104",
  "hospitalName": "City General Hospital",
  "department": "General Medicine",
  "priorityLevel": "ROUTINE",
  "status": "WAITING",
  "patientsAhead": 4,
  "estimatedWaitMins": 25,
  "predictionSource": "MMC_MODEL",
  "lastUpdated": "2026-12-18T18:02:00Z"
}
```
*Privacy Rule:* Public responses must **NEVER** include patient names, phone numbers, diagnoses, or internal database IDs—only anonymous token codes and aggregate bed counts.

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

### Incremental Build Order (Milestone 2)
Execute **only one step per user request**, verify live, and pause for review:

| Step | Scope | Verified Result |
| :-: | :--- | :--- |
| **M2-Step 1** | Docker `postgres:16-alpine` + `.env.example` + Django/DRF scaffold + `GET /api/core/healthz` | `healthz` returns HTTP 200 with DB connected on `localhost:8000` |
| **M2-Step 2** | `Hospital`, `Ward`, and `Bed` models + migrations + idempotent seed script | Seeded PostgreSQL tables matching CareGrid API contracts |
| **M2-Step 3** | Public read endpoint `GET /api/core/public/city-availability` | Live JSON matching `mockData.js` contract from PostgreSQL |

---

## 6. Active Milestone 3: `frontend-command-center/`

### Approved Tech Stack (Do Not Add Unapproved Packages)
- **Approved npm packages:** `@reduxjs/toolkit`, `react-redux`, `react-router-dom` (plus Vite + React template defaults).
- **Bootstrap 5.3.9:** Loaded via verified **Bootstrap 5.3.9 CSS CDN `<link>` with SRI hash** (matching `public-status-portal/index.html`).
- **Dev server port:** `http://localhost:5174` (`strictPort: true` in `vite.config.js`).
- **Auth token storage:** In-memory Redux state **only** (never `localStorage` or `sessionStorage`).

### Incremental Build Order (Milestone 3)
Execute **only one step per user request**, verify live, and pause for review:

| Step | Scope | Verified Result |
| :-: | :--- | :--- |
| **M3-Step 1** | Scaffold `frontend-command-center/` + Redux Toolkit auth store + React Router + Staff Login wired to Django JWT | Login works on `localhost:5174`, displays verified `/api/core/auth/me` role & hospital scope |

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
