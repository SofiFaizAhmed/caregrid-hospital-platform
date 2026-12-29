# CareGrid — Free-Tier Deployment Runbook (Render Free + Neon PostgreSQL)

> **Planning only.** This runbook covers a portfolio with fictional data. Never use it for care, patient data or emergency requests. Review [the release checklist](RELEASE_REVIEW.md) before creating any services. Deployment needs separate approval.

The local Mac launcher offers practice dashboards, combined hospital cards and simulated ambulance trips. The hosted build uses the normal password form and separate directory and practice views. It excludes the launcher and the ambulance workflow. Keep local flags off. To show trips online later, first design isolated fictional workspaces with authorized accounts, protected status changes and a safe reset process.

Check the [Render free service limits](https://render.com/docs/free) and [Neon plans](https://neon.com/docs/introduction/plans) again when ready. Render shares 750 free web service hours per workspace each calendar month. Plan for cold starts. Neon limits apply per project. Close unused polling tabs. Review bandwidth, build allowances and billing settings before activation.

---

## 1. Architecture Overview

| Component | Hosting Tier | Repo Directory | Notes |
| :--- | :--- | :--- | :--- |
| **Database** | **Neon Free PostgreSQL** | Managed external DB | 1 GB storage, 100 CU-hours/mo, 5 GB egress/mo, mandatory TLS (`sslmode=verify-full`), auto-scales to zero after 5 min idle. Does **not** expire after 30 days. |
| **Backend API** | **Render Free Web Service (Docker)** | `services/hospital-core-service/` | Runs Gunicorn (`--workers 1 --threads 4 --timeout 60`). Spins down after 15 min idle (~50–60s cold start). **No SSH/Shell, no Pre-Deploy Commands, and no One-Off Jobs on Free tier.** |
| **Staff & Public SPA** | **Render Free Static Site** | `frontend-command-center/` | Served over HTTPS CDN. Requires SPA Rewrite rule (`/*` → `/index.html`). |
| *(Reference Only)* | Local only | `public-status-portal/` | Keep local as reference; do not deploy separately unless needed. |

---

## 2. Step-by-Step Database Setup (Neon Free PostgreSQL)

1. Create a Neon project (PostgreSQL 16) in the region closest to your Render Web Service.
2. Copy **two** connection strings (never commit either one):
   - **Direct (non-pooled) URL** — used **once** from your Mac for schema migrations and seeding.
   - **Pooled URL** — pasted into Render as `DATABASE_URL` for live web traffic.
3. Ensure both URLs enforce verified TLS:
   - CareGrid's `config/settings.py` automatically defaults `sslmode` to **`verify-full`** when `DATABASE_URL` has no explicit `sslmode` parameter.
   - Replace `sslmode=require` with `sslmode=verify-full`. Preserve channel binding. Hosted startup rejects weaker TLS modes. The app defaults to `sslrootcert=system` for current libpq. Verify trust roots in the actual runtime and test both endpoints before use. See [PostgreSQL certificate verification](https://www.postgresql.org/docs/current/libpq-ssl.html).

---

## 3. Manual Migrations & One-Time Seeding (From Your Mac Over TLS)

Only after approval, use an isolated checkout with no local .env. Inject the backend settings from section 4 privately into an ephemeral shell, using the direct database URL for maintenance. Never type credentials into tracked files, shell history or build commands. Verify the target project and branch, confirm a recoverable backup and inspect the migration plan before any write.

```bash
cd services/hospital-core-service
source .venv/bin/activate

export CAREGRID_HOSTED=true
export PYTHON_DOTENV_DISABLED=1
python manage.py check --deploy
python manage.py migrate --plan

# 1. Apply additive schema migrations safely.
python manage.py migrate --noinput

# 2. On a new practice database. Existing hospital names and disabled states are preserved.
python manage.py seed_caregrid

# 3. Set a unique password interactively for each authorized practice account.
python manage.py changepassword nurse_hosp001
python manage.py changepassword admin_hosp001
```

When `DJANGO_DEBUG=False`, newly seeded staff start with unusable passwords. Hosted queues start empty. Leave unused accounts locked. Rotate previously shared credentials individually. Seeding preserves existing passwords. Never enter real patient details or use example credentials on a hosted system.

Keep `CAREGRID_ENABLE_STAFF_INVITATIONS=False` in Django and `VITE_ENABLE_STAFF_INVITATIONS=false` in the frontend until a delivery method is approved and tested. The directory contains public names and localities. The simulation has fictional facilities, counts and queues.

Seeded accounts include
- `nurse_hosp001` (`TRIAGE_NURSE`, `hosp-001`)
- `nurse_hosp002` (`TRIAGE_NURSE`, `hosp-002`)
- `admin_hosp001` (`HOSPITAL_ADMIN`, `hosp-001`)
- `city_admin` (`CITY_AUTHORITY`, no managed city assigned by this seed). Leave it locked unless a specific city scope has been provisioned and verified.

Existing `PublicUserProfile` accounts are never promoted, and existing staff accounts with different roles/hospitals are never overwritten.

---

## 4. Backend Service Setup (Render Free Web Service)

- **Runtime:** Docker
- **Root Directory:** `services/hospital-core-service`
- **Health Check Path:** `/api/core/healthz`
- **Required Environment Variables:**
  - `CAREGRID_HOSTED=true` enables the hosted safeguards even outside Render.
  - `DJANGO_ALLOWED_HOSTS=<your-render-api>.onrender.com` uses an exact hostname. Render's supplied hostname is also recognized.
  - `CAREGRID_ENABLE_STAFF_INVITATIONS=False` keeps onboarding closed. Outgoing email is disabled in the hosted portfolio.
  - `DATABASE_URL` → Neon **pooled** URL (`sslmode=verify-full`)
  - `DJANGO_SECRET_KEY` → random 50+ char key (different from local)
  - `DJANGO_DEBUG=False`
  - `DJANGO_ENABLE_ADMIN=False` *(returns `404` on `/admin/` while React `/api/core/...` stays live)*
  - `DJANGO_SECURE_SSL_REDIRECT=True`
  - `DJANGO_SECURE_HSTS_SECONDS=3600` *(raise only after confirming HTTPS works end-to-end)*
  - `CORS_ALLOWED_ORIGINS=https://<your-static-site>.onrender.com` *(exact origin, never `*`)*
  - `CSRF_TRUSTED_ORIGINS=https://<your-static-site>.onrender.com`
  - `DJANGO_NUM_PROXIES=0` *(default safe value — see note below before changing)*
  - `THROTTLE_RATE_AUTH_LOGIN=10/min`
  - `THROTTLE_RATE_AUTH_REFRESH=30/min`
  - `THROTTLE_RATE_PUBLIC_TOKEN=60/min`
  - `THROTTLE_RATE_PUBLIC_SIGNUP=10/hour`
  - `POSTGRES_CONN_MAX_AGE=0`
- **Important note on `DJANGO_NUM_PROXIES`:** Render routes requests through Cloudflare's edge and internal load balancers. Before raising `DJANGO_NUM_PROXIES` above `0`, inspect the real `X-Forwarded-For` header chain on a live test request so DRF's throttling extracts the genuine client IP without trusting spoofed headers.
- Django's in-memory request limits are approximate, per process and reset on restarts. Verify the proxy chain and a persistent abuse control before public access. See [DRF throttling](https://www.django-rest-framework.org/api-guide/throttling/).

---

## 5. Frontend Setup (Render Free Static Site)

- **Root Directory:** `frontend-command-center`
- **Build Command:** `npm ci && npm run build`
- **Publish Directory:** `dist`
- **Build-Time Environment Variables** *(public — NEVER put secrets here)*:
  - `CAREGRID_HOSTED=true` for the build process
  - `VITE_ENABLE_STAFF_INVITATIONS=false`. Leave every local practice flag unset.
  - `VITE_API_BASE_URL=https://<your-render-api>.onrender.com`
  - `VITE_IDLE_TIMEOUT_MS=300000`
  - `VITE_IDLE_WARNING_MS=60000`
- **Required SPA Rewrite Rule** *(Redirects/Rewrites tab)*:
  - **Source:** `/*`
  - **Destination:** `/index.html`
  - **Action:** **`Rewrite`** *(not Redirect — otherwise refreshing `/login`, `/dashboard`, `/home`, or `/hospitals` returns `404`)*

---

## 6. Backups & Rollback Procedure

- **Neon Free Recovery Limits:**
  - **6-hour Point-in-Time Restore (PITR)** window (up to 1 GB change history).
  - **1 manual snapshot** (scheduled automated backups require a paid Neon plan).
- **Before any schema change:**
  1. Take your manual snapshot in Neon (or run `pg_dump` locally over TLS to an encrypted folder **outside** Git — never commit `.sql` dumps).
  2. Keep all Django migrations **additive** so rolling back app code never breaks older columns.
- **Rollback — Backend (Render Web Service):** Open Render Dashboard → **Deploys** → click **Rollback** on the previous working deploy.
- **Rollback — Frontend (Render Static Site):** Run `git revert <bad-commit>` and push to trigger an automatic clean rebuild (or redeploy a prior working commit).
- **Restore rehearsal** — Restore a backup into a separate branch, verify fictional row counts, permissions and pending migrations. Record the last recoverable time and recovery duration. A code rollback alone cannot recover lost data.
- **Hosted smoke test before sharing** — Check HTTPS, health and public cities. Confirm the Django admin and preview sign-in routes are absent. Refresh deep links for login, hospitals and dashboard. In separate sessions check a public signup, scoped staff and hospital-admin credentials, a bed verification and one fictional receipt. Check private responses for no-store. Verify that hosted logs omit credentials, request bodies, codes and location. Stop traffic on any role mismatch or data leak and return both services to their last compatible versions.
