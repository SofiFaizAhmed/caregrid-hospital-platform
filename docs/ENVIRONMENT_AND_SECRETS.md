# Environment Configuration & Secrets Guide

Keep all secrets out of Git and Docker images. An old development password appears in Git history. Treat it as exposed until the owner confirms rotation everywhere it was reused. See [the release review](RELEASE_REVIEW.md). This guide covers local development with fictional data only.

## 1. First-Time Local Setup

1. Copy the template in the repository root:
   ```bash
   cp .env.example .env
   ```
2. Generate a random `DJANGO_SECRET_KEY`:
   ```bash
   python3 -c "import secrets; print(secrets.token_urlsafe(50))"
   ```
3. Edit `.env` and replace the placeholder values for `POSTGRES_PASSWORD`, `DJANGO_SECRET_KEY`, and optionally `CAREGRID_DEMO_PASSWORD` (fictional local seed account password).
4. Start the local stack:
   ```bash
   docker compose up -d --build
   ```
   If `.env` is missing `POSTGRES_PASSWORD` or `DJANGO_SECRET_KEY`, Docker Compose fails immediately instead of booting with weak defaults.

## 2. Server-Side Secrets vs. Public `VITE_*` Variables

| Type | Examples | Where It Lives | Safe for Secrets? |
| --- | --- | --- | --- |
| Server-side secrets | `POSTGRES_PASSWORD`, `DJANGO_SECRET_KEY`, `CAREGRID_DEMO_PASSWORD` | Root `.env` (untracked) → injected into containers at runtime | Yes (never baked into images or sent to browsers) |
| Public build-time config | `VITE_API_BASE_URL`, `VITE_IDLE_TIMEOUT_MS`, `VITE_IDLE_WARNING_MS` | Compiled into static JS bundle by Vite at `docker build` time | **No — every user can read these in DevTools** |

If you change a `VITE_*` variable, rebuild the frontend image (`docker compose up -d --build public-portal command-center`).

## 3. Changing `POSTGRES_PASSWORD` on an Existing Volume

PostgreSQL only reads `POSTGRES_PASSWORD` **the first time** it initializes an empty data directory (`caregrid_pgdata`).

If you change `POSTGRES_PASSWORD` in `.env` later:
- Existing data in `caregrid_pgdata` keeps the **old** password, so Django will fail to authenticate.
- Either update the password inside Postgres (`ALTER USER ... WITH PASSWORD ...`), or—only if you are happy wiping local fictional data—recreate the volume with `docker compose down -v` and run `docker compose up -d` plus `seed_caregrid`.

## 4. How Production Differs (Future Planning Only)

Production deployments are out of scope for this local setup. Before any real deployment, CareGrid would require:
- A managed secret store (e.g., cloud secrets manager or Vault) and CI/CD secret injection instead of local `.env` files.
- `DJANGO_DEBUG=False`, strict `DJANGO_ALLOWED_HOSTS` / `CORS_ALLOWED_ORIGINS`, TLS/HTTPS, and a production WSGI server (e.g., Gunicorn).
- Regular rotation of database credentials and signing keys, plus separate non-demo accounts.
