# CareGrid local setup for simulated hospital operations

The public directory uses selected real hospital names and localities from the government sources linked in the interface. The commands here populate the separate simulation only. Never use real patient information.

> **Which setup should I use?** The [Mac walkthrough](LOCAL_PORTFOLIO.md) and [private rehearsal](PRIVATE_REHEARSAL.md) use 40 practice hospitals across six cities. The sample commands below populate a smaller, separate local dataset. Keep them away from the shared rehearsal database.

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

> **Important:** Rebuilding or restarting the frontend alone **cannot** add cities or hospitals to the database. The frontend reads its city list dynamically from `GET /api/core/public/cities`, so new demo cities appear only after the missing additive seed commands have been run against your intended local database.

---

## How setup preserves existing records

Run only the commands for the facilities you need.

- **New Delhi** uses `seed_caregrid`. It creates missing records and preserves existing hospital names, disabled states, bed statuses, staff passwords and queue settings. It skips existing usernames without a matching staff profile.
- **`seed_maharashtra_demo` (additive):** Uses `get_or_create` for hospitals, wards, beds, OPD queues, and tokens — never overwrites existing records or staff passwords. If a target username (`nurse_csn001` or `admin_csn001`) already exists with a conflicting profile, it logs a warning and skips that account (`skipped conflicts: N`). It does not abort on a pre-existing `hosp-csn-*` hospital code with a mismatched `city_id`, so run the read-only conflict check in Scenario B first.
- **`seed_multi_city_demo` (additive + fail-closed preflight):** Uses `get_or_create` only and runs a read-only conflict preflight before writing anything. It aborts immediately with `CommandError` and **zero changes** if a target hospital code exists with a different (or blank) `city_id`, or if a target demo username exists with a `PublicUserProfile`, a missing `StaffProfile`, a different role, or a different hospital assignment.

---

## Scenario A — Fresh Disposable Local Database

Use this **only** when starting from a brand-new, empty disposable local PostgreSQL database (never your customized existing demo database).

### 1. Double-check the target database
Confirm `POSTGRES_DB` / `DATABASE_URL` points to your **new empty disposable local database** — never a hosted, production, or customized database.

### 2. Apply migrations
```bash
python manage.py migrate
```
*(When using Docker Compose against a fresh local volume, prefix Django commands with `docker compose exec backend`.)*

### 3. Seed all 6 fictional demo cities
For local development (`DJANGO_DEBUG=True`):
```bash
python manage.py seed_caregrid
python manage.py seed_maharashtra_demo
python manage.py seed_multi_city_demo
```

With `DJANGO_DEBUG=False`, fresh staff accounts are locked and sample visits are skipped. Set a unique password interactively with `python manage.py changepassword <username>` for each authorized account. Existing passwords remain unchanged. In local development, accounts without a configured password also start locked. To enforce distinct local role passwords with `--require-env-passwords`, set these variables in your private environment.
- `seed_caregrid`: `CAREGRID_DEMO_NURSE_PASSWORD`, `CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD`, `CAREGRID_DEMO_CITY_ADMIN_PASSWORD`
- `seed_maharashtra_demo` & `seed_multi_city_demo`: `CAREGRID_DEMO_NURSE_PASSWORD`, `CAREGRID_DEMO_HOSPITAL_ADMIN_PASSWORD`

### 4. Verify city list and totals
Skip ahead to **Verify City List & Expected Results** below.

---

## Scenario B — Upgrading an Existing New Delhi Demo Database (Preserve Edits)

Use this when you **already** have a local New Delhi demo database (and may have edited hospital names, deactivated hospitals, changed bed statuses, or added staff accounts).

Skip the New Delhi command when those records already exist. Running it again can add missing fixture records.

### 1. Back up your local database first
Before running any migration or seed command, create a local backup (adjust container/service/db variables to match your local setup):
```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' > caregrid_local_backup.dump
```
*(Keep backup files out of Git; do not commit `.dump` files.)*

### 2. Verify which database you are targeting
Check the active database name and host **before** writing anything (do not print passwords or secret values):
```bash
docker compose exec backend python manage.py shell -c "from django.db import connection; print(connection.settings_dict.get('NAME'), connection.settings_dict.get('HOST'), connection.settings_dict.get('PORT'))"
```
Stop immediately if it is not your intended local demo database.

### 3. Check migration status
```bash
docker compose exec backend python manage.py showmigrations core
docker compose exec backend python manage.py migrate --plan
```
If unapplied migrations appear (for example, `0014_hospital_city_id`), apply them:
```bash
docker compose exec backend python manage.py migrate
```
*(If your backend container code is behind your local checkout, rebuild/update the `backend` image first.)*

### 4. Verify the additive commands exist
```bash
docker compose exec backend python manage.py help seed_maharashtra_demo
docker compose exec backend python manage.py help seed_multi_city_demo
```

### 5. Check for hospital code & username conflicts (read-only)
Inspect whether any target codes or demo usernames already exist before running the additive commands:
```bash
docker compose exec backend python manage.py shell -c "
from django.contrib.auth import get_user_model
from core.models import Hospital, PublicUserProfile, StaffProfile
target_codes = [
    'hosp-csn-001', 'hosp-csn-002',
    'hosp-sgr-001', 'hosp-sgr-002',
    'hosp-jmu-001', 'hosp-jmu-002',
    'hosp-mum-001', 'hosp-mum-002',
    'hosp-blr-001', 'hosp-blr-002',
]
target_users = [
    'nurse_csn001', 'admin_csn001',
    'nurse_sgr001', 'admin_sgr001',
    'nurse_jmu001', 'admin_jmu001',
    'nurse_mum001', 'admin_mum001',
    'nurse_blr001', 'admin_blr001',
]
print('Existing hospitals:', list(Hospital.objects.filter(code__in=target_codes).values('code', 'city_id', 'is_active')))
U = get_user_model()
for u in U.objects.filter(username__in=target_users):
    sp = StaffProfile.objects.filter(user=u).select_related('hospital').first()
    pub = PublicUserProfile.objects.filter(user=u).exists()
    print('Existing user:', u.username, 'public:', pub, 'role:', sp.role if sp else None, 'hospital:', sp.hospital.code if sp and sp.hospital else None)
"
```
If any target hospital code has a mismatched/blank `city_id` or any target username has an unexpected profile, resolve that manually before continuing — do not force overwrites.

### 6. Run ONLY the missing additive seed commands (omit `seed_caregrid`)
For local development (`DJANGO_DEBUG=True`), run only the additive commands for cities missing from your database:
```bash
docker compose exec backend python manage.py seed_maharashtra_demo
docker compose exec backend python manage.py seed_multi_city_demo
```
Both commands are safe to re-run — a second run leaves existing hospitals, inactive flags, bed edits, queues, tokens, and staff passwords unchanged.

On a fresh hosted-mode database, queues start empty. Local sample counts below assume this guide’s development settings.

*(Reminder: simply rebuilding `command-center` or refreshing the browser will **not** populate new cities in the database.)*

---

## Verify City List & Expected Results

```bash
curl -s http://localhost:8000/api/core/public/cities
curl -s "http://localhost:8000/api/core/public/city-availability?city=Bangalore"
curl -s -o /dev/null -w "%{http_code}\n" "http://localhost:8000/api/core/public/city-availability?city=Aurangabad"
```

Expected results when all 6 cities are seeded:
- `GET /api/core/public/cities` lists **6 active cities** (`Bengaluru, Karnataka`, `Chhatrapati Sambhajinagar (Aurangabad), Maharashtra`, `Jammu, Jammu and Kashmir`, `Mumbai, Maharashtra`, `New Delhi`, `Srinagar, Jammu and Kashmir`) with matching `cityOptions`.
- `GET /api/core/public/city-availability?city=Bangalore` resolves to `bengaluru-ka` and returns `hosp-blr-001` and `hosp-blr-002` (`2` hospitals).
- `GET /api/core/public/city-availability?city=Aurangabad` returns **`400`** with `code: "CITY_AMBIGUOUS"` and both Maharashtra and Bihar candidates.
- Total fictional demo hospitals (when all 5 New Delhi hospitals are active): **15** (`5` New Delhi + `2` Chhatrapati Sambhajinagar + `8` across Srinagar, Jammu, Mumbai, and Bengaluru).

*(If you deactivated a New Delhi hospital locally, it remains inactive and `GET /api/core/public/cities` will still list `New Delhi` as long as at least one active New Delhi hospital remains.)*

### Fictional Demo Staff Accounts Created by the Additive Commands
Each account is strictly scoped to its own single fictional hospital:
- Chhatrapati Sambhajinagar (`hosp-csn-001`): `nurse_csn001`, `admin_csn001`
- Srinagar (`hosp-sgr-001`): `nurse_sgr001`, `admin_sgr001`
- Jammu (`hosp-jmu-001`): `nurse_jmu001`, `admin_jmu001`
- Mumbai (`hosp-mum-001`): `nurse_mum001`, `admin_mum001`
- Bengaluru (`hosp-blr-001`): `nurse_blr001`, `admin_blr001`
