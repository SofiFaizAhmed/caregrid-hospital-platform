# CareGrid portfolio release review

**Use the local preview for the walkthrough. Hold public release.** The ambulance workflow is in local commit `0799df5`. This review covers the follow-up working tree too. No push, hosted connection, real call or deployment was part of this review. All operational data was fictional.

## What changed for visitors, staff and administrators

See [the Mac guide](LOCAL_PORTFOLIO.md) for exact clicks. The User button opens a sample visitor. Staff choose a city, hospital and shift. Admin selects a city. The browser sends the selected sample username to the disposable launcher. Its local check accepts only generated accounts on the expected loopback connection, host and browser origin. The normal Django sign-in flow still checks account state, throttles and records login. The React application fetches the authorized profile before routing. A tab alone grants no permissions.

These controls are intentionally available to anyone using the Mac while this preview runs. Close the preview when finished. Never forward the ports. The optional password helper creates a private temporary file only when requested. No identity assurance is implied by local shortcuts.

- `scripts/local_preview.py:37,76,115,148,159` creates accounts, checks the request and temporary database, and controls the password file.
- `frontend-command-center/src/components/PracticeLogin.jsx:7,24,41,49,57` renders the choices. `frontend-command-center/src/utils/practice.js:7,34` limits visibility and maps valid choices.
- `frontend-command-center/src/pages/LoginPage.jsx:258,658`, `frontend-command-center/src/store/authSlice.js:18` and `frontend-command-center/src/services/api.js:119` share the normal profile and session flow.
- `services/hospital-core-service/core/views.py:142,200,373` marks login, refresh and profile responses private and uncached. `core/test_deployment.py:53` verifies successful responses.

## Browser observations

Chromium sessions used separate contexts on a disposable local database at 375 and 1366 CSS pixels. Device location was mocked. No real dispatch or phone link was used.

1. Keyboard selection and sign-in opened the visitor, nurse, doctor and city dashboards. Switching cities reset the hospital. Each shortcut sent only a username. Each role landed on its expected route. No horizontal page overflow was observed in the checked views.
2. Create Account with a fictional username → sign out → Staff → Sign in with password → enter that public account. The user returned to the public page. Signing out cleared the password.
3. Admin changed the AIMS practice fleet. A visitor sent and cancelled a request. A second request reached AIMS staff. A different hospital had no assignment action. Staff assigned a unit, started the journey and completed it. The visitor saw each update and the free fleet recovered. Reducing the fleet below the busy unit was refused at phone width.
4. After restarting 5186, new User, Staff and Admin sessions opened. The AIMS fleet showed two free, no pending or completed requests. Opening the visitor call timer and ending it sent no ambulance request.

These are browser automation results. Safari, physical devices, real geolocation and hosted performance remain unverified. Bed and OPD regressions in this pass were covered by automated tests. No fresh manual bed or receipt walkthrough was claimed.

## Automated results

| Check | Local result |
|---|---|
| Django `python manage.py check` and `python manage.py makemigrations --check --dry-run` | No issues or pending model changes |
| `python manage.py test core` | 135 passed on isolated PostgreSQL 15.17 |
| `npm test` in `frontend-command-center` and `public-status-portal` | 166 and 15 passed |
| `npm run lint` and `npm run build` in each frontend | Both passed |
| `python -m pip check` and `npm ls --all --offline` | Installed dependencies consistent. Current vulnerability advisories unverified |
| Hosted rehearsal in a temporary copy | Eight unsafe Django configurations and eight unsafe frontend configurations refused. No live database connection. The generated bundle included ordinary login and the intended HTTPS API origin. The preview login and ambulance API paths were absent. |
| `python manage.py check --deploy` with generated settings | Zero errors. W005 and W021 remain because HSTS subdomains and preload are off in `config/settings.py:136-137`. Review after domain ownership and HTTPS coverage are known. |

The initial rehearsal failed with mail.E001. Hosting now refuses outgoing mail explicitly in `config/mail.py:6` and `config/settings.py:349`. No warning was suppressed. A first bundle inspection also found unused preview code. The direct Vite development check removed it. Hosting guard tests are in `core/test_deployment.py:17`. The local-only ambulance endpoint check is in `core/test_ambulance.py:95`.

## Defensive review

Paths beginning with `core/` or `config/` are under `services/hospital-core-service/`. Paths beginning with `src/` are under `frontend-command-center/`. PASS covers only the specified evidence. N/A means no feature found among the application routes and sources inspected. This is a local review, without offensive testing or certification.

| Area | Result | Scope and evidence |
|---|---|---|
| Rendering | PASS | Usernames and selected hospital names use React text expressions in `src/pages/HospitalsPage.jsx:252` and `src/components/PracticeLogin.jsx:43`. No raw HTML insertion found in the two frontend source trees. |
| Access to other records | PASS | Sample hospital and city isolation covered by `core/test_ambulance.py:65`, `core/test_city_capacity.py:43` and `core/tests.py:4267,6582`. See the legacy observer exception below. |
| Admin permissions | PASS | `config/urls.py:26` gates Django admin. `core/permissions.py:214` checks hospital admin. `core/tests.py:4516,5391,5408` cover scope, admin disabled and invitation closure. |
| Browser secrets | PASS | `frontend-command-center/vite.config.js:5-18` rejected the tested public secret variable and preview flags. `src/store/store.js:8` disables Redux extension history. Login body and bundle checks above. Real host environment unverified. |
| AI tools | N/A | No assistant or action tool in the application route inventory, `core/urls.py:35-133`. |
| Mass assignment | PASS | `core/views.py:227` and `core/tests.py:4178,5596` restrict public signup and privileged invitation fields. |
| Server totals | PASS | `core/ambulance.py:42-62` counts busy units server side, checks stale edits and protects busy units. `core/services.py:1829,2063` handles bed totals and additions. No commerce prices. |
| Payment webhooks | N/A | No payment routes found in `core/urls.py:35-133`. |
| Coupons | N/A | No purchase or redemption feature for discounts in `core/urls.py:35-133`. |
| Quantities | PASS | `core/services.py:1918` rejects invalid bed quantities. `core/ambulance.py:56` allows 0 to 20 vehicles. Zero deliberately closes an idle fleet. See `core/tests.py:4693` and `core/test_ambulance.py:83`. |
| Login throttling | PASS | `config/settings.py:228` and `core/tests.py:5442,6251` cover burst rejection. Shared enforcement across restarts, client IP mapping and persistent lockout are unverified. |
| Database filters | PASS | `core/services.py:415,782` uses ORM filters. Directory search runs locally in `src/utils/hospitalDirectory.js:198`. The health query in `core/views.py:272` is constant. |
| Secret hygiene | FAIL | A development password appeared in reachable Git history, including `51bd736:frontend-command-center/src/pages/LoginPage.jsx:12` and `b0f10f8:services/hospital-core-service/core/management/commands/seed_caregrid.py:141`. No current match for that marker. **Rotation remains UNVERIFIED.** |
| File uploads | N/A | No upload handler, file field or upload route found in the reviewed core and frontend source trees. See `core/urls.py:35-133`. |

The current-file scan checks selected patterns and filenames. The local history check targeted the known development credential marker. It cannot establish the absence of every other secret. No credentials were tested or disclosed.

## Before public sharing

1. Confirm replacement or retirement everywhere the former password was used. Provision unique, private, least-privileged accounts and independent hosted database and signing credentials. Keep invitations and email off. Existing accounts keep their old passwords when re-seeded. See `core/tests.py:193,215`.
2. Leave the older unassigned city observer locked. It has cross-hospital read scope by design in `core/permissions.py:101-102` and `core/tests.py:825`. A city capacity manager requires a managed city in `core/views.py:1112`. Test assigned scope before issuing access. Decide whether to remove the legacy observer policy before wider onboarding.
3. Decide how to present the local-only ambulance workflow online. A private recorded walkthrough can show it while the hosted app uses separate directory and simulated views. An interactive hosted version needs isolated fictional data and scoped accounts. Never publish the launcher.
4. Follow the [hosting runbook](DEPLOYMENT_FREE_TIER.md). Confirm directory reuse terms and attribution. Check current dependency advisories, HTTPS and database certificate verification, proxy identity, persistent abuse controls, redaction, backups, a timed restore, rollback and a hosted smoke test. All remain unverified on a real host.
5. Review the [Django deployment checklist](https://docs.djangoproject.com/en/6.1/howto/deployment/checklist/) and [DRF throttle limitations](https://www.django-rest-framework.org/api-guide/throttling/). Test the intended release commit again after approval. No public or clinical readiness claim follows from local tests.
