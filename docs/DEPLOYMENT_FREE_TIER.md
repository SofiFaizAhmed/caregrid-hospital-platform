# CareGrid — Free-Tier Deployment Runbook (Render Free + Neon PostgreSQL)

> **Private rehearsal** — Follow [the one-service instructions](PRIVATE_REHEARSAL.md) on `preview/private-rehearsal`. The separate static site and API plan below does not include the access screen.

> **Planning only.** This runbook covers a portfolio with fictional data. Never use it for care, patient data or emergency requests. Review [the release checklist](RELEASE_REVIEW.md) before creating any services. Deployment needs separate approval.

For a private online rehearsal, enable the two hosted portfolio settings below. Use one dedicated fictional database shared by the participants. The visitor sees sample hospitals after sign-in. The public directory has real names with unknown availability. Staff and city managers use passwords. Never publish the Mac launcher or its sign-in shortcuts. With both portfolio settings off, the standard build excludes trips. See [the role walkthrough and local evidence](HOSTED_PORTFOLIO.md).

Check [Render free service limits](https://render.com/docs/free) and [Neon plans](https://neon.com/docs/introduction/plans) before activation. Verify the workspace's remaining hours, storage, compute, bandwidth, build allowances and billing settings. Plan for cold starts and close unused polling tabs.

---

## 1. Architecture Overview

| Component | Hosting Tier | Repo Directory | Notes |
| :--- | :--- | :--- | :--- |
| **Database** | **Neon Free PostgreSQL** | Managed external DB | One empty PostgreSQL database for the exercise. Verify both direct and pooled connections with [Neon TLS guidance](https://neon.com/docs/connect/connect-securely). |
| **Backend API** | **Render Free Web Service (Docker)** | `services/hospital-core-service/` | Gunicorn. Run setup from an approved operator environment. Allow for startup delays after idle periods. [Free service restrictions](https://render.com/docs/free) |
| **Staff & Public SPA** | **Render Free Static Site** | `frontend-command-center/` | Served over HTTPS CDN. Requires SPA Rewrite rule (`/*` → `/index.html`). |
| *(Reference Only)* | Local only | `public-status-portal/` | Keep local as a reference. |

---

## 2. Step-by-Step Database Setup (Neon Free PostgreSQL)

1. After approval, choose a dedicated empty project and a region near the API. Use a separate database for each independent practice group. Keep existing projects and backups intact.
2. Copy **two** connection strings (never commit either one):
   - **Direct (non-pooled) URL** — reserved for an authorized operator performing maintenance.
   - **Pooled URL** — pasted into Render as `DATABASE_URL` for live web traffic.
3. Ensure both URLs enforce verified TLS:
   - CareGrid's `config/settings.py` automatically defaults `sslmode` to **`verify-full`** when `DATABASE_URL` has no explicit `sslmode` parameter.
   - Replace `sslmode=require` with `sslmode=verify-full`. Preserve channel binding. Hosted startup rejects weaker TLS modes. The app defaults to `sslrootcert=system` for current libpq. Verify trust roots in the actual runtime and test both endpoints before use. See [PostgreSQL certificate verification](https://www.postgresql.org/docs/current/libpq-ssl.html).

---

## 3. Prepare the fictional portfolio once

Only after approval, use a clean checkout of the reviewed release with no local `.env`. Supply the backend settings in section 4 privately to a temporary operator shell with the **direct** database URL. Keep secrets out of shell history and build commands. Leave traffic and signup closed until setup succeeds.

```bash
cd services/hospital-core-service
source .venv/bin/activate
export CAREGRID_HOSTED=true
export CAREGRID_HOSTED_PORTFOLIO=true
export PYTHON_DOTENV_DISABLED=1
python manage.py check --deploy
python manage.py migrate --plan
```

Verify the target project, database, branch, certificate trust, backup and migration plan before writing. Resolve unexpected warnings first. Use only the command below to populate a fresh migrated portfolio. It refuses to proceed if any user or hospital already exists. If it refuses, stop and verify the target. Never clear or re-seed an existing database.

```bash
python manage.py migrate --noinput
python manage.py seed_hosted_portfolio
```

Expect 15 fictional hospitals, 15 empty General Medicine queues, 30 hospital staff and 6 city managers. All 36 privileged accounts initially have unusable passwords. Use the following interactive commands only for the intended Aurangabad rehearsal participants. Give each authorized person a unique password privately. Leave all unused accounts locked.

```bash
python manage.py changepassword nurse_sample-hosp-csn-001
python manage.py changepassword admin_chhatrapati-sambhajinagar-mh
```

The visitor uses **User → Create Account** with fictional details. Only the operator can provide staff and city credentials in this setup. Keep invitations and email off. Confirm that all previously disclosed credentials were retired anywhere they were used. This setup creates new accounts and cannot rotate older ones. Remove the operator credentials from the temporary environment after use.

---

## 4. Backend Service Setup (Render Free Web Service)

- **Runtime:** Docker
- **Root Directory:** `services/hospital-core-service`
- **Health Check Path:** `/api/core/healthz`
- **Required Environment Variables:**
  - `CAREGRID_HOSTED=true` enables the hosted safeguards even outside Render.
  - `CAREGRID_HOSTED_PORTFOLIO=true` enables the shared fictional workspace and trip API. Keep this off outside the dedicated exercise.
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
  - `CAREGRID_HOSTED=true` for the production build process. Use a compatible Node 22 release.
  - `VITE_HOSTED_PORTFOLIO=true` for the interactive build. Match the backend setting and rebuild when changing it. [Vite exposes these values in browser code](https://vite.dev/guide/env-and-mode).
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

- Confirm the recovery window, snapshot allowance and restore method for the actual plan before enabling writes. [Neon plans](https://neon.com/docs/introduction/plans)
- **Before any schema change:**
  1. Take your manual snapshot in Neon (or run `pg_dump` locally over TLS to an encrypted folder **outside** Git — never commit `.sql` dumps).
  2. Keep all Django migrations **additive** so rolling back app code never breaks older columns.
- **Rollback** — Restrict traffic first. Restore the last compatible backend and frontend releases together with their matching settings. For an emergency trip shutdown, disable `CAREGRID_HOSTED_PORTFOLIO` on the API and restart it, then rebuild the frontend with `VITE_HOSTED_PORTFOLIO` unset. Do not treat this switch as a full shutdown of account, bed or queue access. If there is no known good release, keep services private. Verify permissions and health before reopening.
- **Restore rehearsal** — Restore a backup into a separate branch, verify fictional row counts, permissions and pending migrations. Record the last recoverable time and recovery duration. A code rollback alone cannot recover lost data.
- **Hosted smoke test before sharing** — Check HTTPS, health, browser origins and deep links to login, hospitals, home and dashboard. Confirm the Django admin and Mac sign-in shortcut are absent. Repeat the [complete role walkthrough](HOSTED_PORTFOLIO.md) with isolated sessions on the actual host. Check private responses for no-store. Verify that logs omit credentials, request bodies, codes and location. Stop traffic on any role mismatch or data leak.
