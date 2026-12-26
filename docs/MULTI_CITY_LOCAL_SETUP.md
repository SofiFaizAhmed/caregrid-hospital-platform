# CareGrid — Multi-City Local Setup Guide (Fictional Demo Data)

> **Warning:** This guide is strictly for enabling **fictional local demo data** on your own developer machine. Do **not** run these demo seeding commands against production databases, real hospital environments, or any database you did not intend to modify.

CareGrid's canonical city registry (`services/hospital-core-service/core/cities.py`) supports 6 demo cities with active hospitals plus distinct state-aware disambiguation for `"Aurangabad"`:

| `city_id` | Canonical Name | State | Seed Command |
| :--- | :--- | :--- | :--- |
| `new-delhi` | New Delhi | Delhi | `seed_caregrid` (5 hospitals) |
| `chhatrapati-sambhajinagar-mh` | Chhatrapati Sambhajinagar (Aurangabad), Maharashtra | Maharashtra | `seed_maharashtra_demo` (2 hospitals) |
| `srinagar-jk` | Srinagar, Jammu and Kashmir | Jammu and Kashmir | `seed_multi_city_demo` (2 hospitals) |
| `jammu-jk` | Jammu, Jammu and Kashmir | Jammu and Kashmir | `seed_multi_city_demo` (2 hospitals) |
| `mumbai-mh` | Mumbai, Maharashtra | Maharashtra | `seed_multi_city_demo` (2 hospitals) |
| `bengaluru-ka` | Bengaluru, Karnataka *(also matches `"Bangalore"`)* | Karnataka | `seed_multi_city_demo` (2 hospitals) |
| `aurangabad-br` | Aurangabad, Bihar *(kept empty & separate)* | Bihar | *(no demo hospitals seeded)* |

Unqualified `"Aurangabad"` always returns `400 CITY_AMBIGUOUS` with both state choices (`chhatrapati-sambhajinagar-mh` and `aurangabad-br`).

---

## Optional Local Steps (Run Only When You Want All 6 Cities Locally)

### 1. Double-check which database you are targeting
Before running any migration or seed command, confirm your `POSTGRES_DB` / `DATABASE_URL` points to your **local Docker demo database** — never a hosted or production database.

### 2. Rebuild the backend container & apply migrations
```bash
docker compose up -d --build backend
docker compose exec backend python manage.py migrate
```

### 3. Seed cities additively (safe to re-run)
For local development (`DJANGO_DEBUG=True`), run:
```bash
docker compose exec backend python manage.py seed_caregrid
docker compose exec backend python manage.py seed_maharashtra_demo
docker compose exec backend python manage.py seed_multi_city_demo
```

If you run with `DEBUG=False` or pass `--require-env-passwords`, provide distinct strong passwords (at least 12 characters, not matching the local fallback):
- `seed_caregrid`: `CAREGRID_DEMO_NURSE_PASSWORD`, `CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD`, `CAREGRID_DEMO_CITY_ADMIN_PASSWORD`
- `seed_maharashtra_demo` & `seed_multi_city_demo`: `CAREGRID_DEMO_NURSE_PASSWORD`, `CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD`

`seed_multi_city_demo` is **strictly additive**:
- It uses `get_or_create` only and never overwrites edited hospital names, bed statuses, paused flags, wards, queues, or staff passwords.
- Before writing anything, it checks for conflicts and aborts with a clear error if a target hospital code exists under a different (or blank) `city_id`, or if a target demo username exists with a `PublicUserProfile`, a missing `StaffProfile`, a different role, or a different hospital assignment.

### 4. Verify city list and totals
```bash
curl -s http://localhost:8000/api/core/public/cities
curl -s "http://localhost:8000/api/core/public/city-availability?city=Bangalore"
curl -s -o /dev/null -w "%{http_code}\n" "http://localhost:8000/api/core/public/city-availability?city=Aurangabad"
```

Expected results when all 3 seed commands have been run:
- `GET /api/core/public/cities` lists **6 active cities** (`Bengaluru, Karnataka`, `Chhatrapati Sambhajinagar (Aurangabad), Maharashtra`, `Jammu, Jammu and Kashmir`, `Mumbai, Maharashtra`, `New Delhi`, `Srinagar, Jammu and Kashmir`) with matching `cityOptions`.
- `GET /api/core/public/city-availability?city=Bangalore` resolves to `bengaluru-ka` and returns `hosp-blr-001` and `hosp-blr-002` (`2` hospitals).
- `GET /api/core/public/city-availability?city=Aurangabad` returns **`400`** with `code: "CITY_AMBIGUOUS"` and both Maharashtra and Bihar candidates.
- Total fictional demo hospitals: **15** (`5` New Delhi + `2` Chhatrapati Sambhajinagar + `8` across Srinagar, Jammu, Mumbai, and Bengaluru).

### Fictional Demo Staff Accounts Created by `seed_multi_city_demo`
Each account is strictly scoped to its own single fictional hospital:
- Srinagar (`hosp-sgr-001`): `nurse_sgr001`, `admin_sgr001`
- Jammu (`hosp-jmu-001`): `nurse_jmu001`, `admin_jmu001`
- Mumbai (`hosp-mum-001`): `nurse_mum001`, `admin_mum001`
- Bengaluru (`hosp-blr-001`): `nurse_blr001`, `admin_blr001`
