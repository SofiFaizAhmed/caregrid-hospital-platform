# CareGrid hosted portfolio rehearsal

**Locally verified with a production build. Still private.** The online exercise uses a dedicated PostgreSQL database shared by participants. Beds, queues, waits and vehicle activity are fictional. Nobody receives a phone call, message or emergency request. Keep real patient information out of every field.

The [deployment guide](DEPLOYMENT_FREE_TIER.md) covers infrastructure and the two opt-in settings. The [Mac preview](LOCAL_PORTFOLIO.md) has its own temporary data and shortcuts. No private launcher credentials carry over.

## Walk through one hospital

Use independent browser profiles for User, Staff and Admin. Use the same API in all three. To check isolation, sign another authorized staff member into the second hospital in a fourth profile.

1. **User** — Open `/login` → **User → Create Account**, choose a fictional username, a unique password and **Aurangabad, Maharashtra**. Returning visitors use **Sign In**. Check that **8 hospitals** appear. Search for **AIMS Hospital**. Its original practice record starts at **4 / 10 ICU** on a fresh seed. Choose **Clear filters** for 40 hospitals across six cities. Both `/home` and `/hospitals` use the same directory. Each name labels a simulation. No operational information comes from the real hospital.
2. **Admin** — Open `/login` → **Admin → Sign In** with the assigned city account. Select AIMS Hospital. Set the fleet to one with **Save fleet**, then set two desks with **Save desks**. The nurse sees the fleet and desks. The visitor sees the desk count on refresh.
3. **Admin → Staff → User** — Select **ICU**, enter **1**, choose **Preview Beds**, then **Add Beds for Readiness Check**. Note the bed number. The visitor should still see **4 / 10** after each step. Sign into **Staff** with the AIMS Hospital nurse account. On **Beds**, search for that number. Use **Refresh Beds** if needed. Choose **Verify Ready**, check **Cleaning completed** and **Equipment and staffing ready**, then **Mark Bed Available**. The visitor should see **5 / 11** automatically. The admin can choose **Refresh capacity**. Further runs start at the last saved count.
4. **Staff** — Use **Pause Public Feed** and confirm. On visitor refresh, the hospital row hides the figures and request action. **Resume Public Feed** restores them. If a refresh fails, retry and verify the latest state before repeating a write.
5. **User → Staff → Admin** — Choose **Preview ambulance → End call**. This sends nothing. Open it again and choose **Send practice request**. Try **Cancel request** while waiting. Send again. Only that hospital's staff should see the pending request. Choose **Accept & assign → Start journey → Complete trip**. Watch the visitor status after each click and the admin's free fleet fall and recover. If all units are busy, staff should wait for a trip to finish and refresh. Never use the exercise for transport.
6. **Staff → User** — Choose **OPD Queue → General Medicine OPD**, enter a fictional anonymous reference, then **Issue Token**. In the visitor session choose **Track OPD**, enter only the private receipt code and choose **Track Token**. With no earlier waiting receipts, **Call Next Patient** changes Waiting to Called. Use **Clear** when finished and sign out of each session. Keep the code out of links and screenshots.

If a privileged login fails, verify the operator enabled that specific account in the same workspace. Selecting a different tab cannot grant access. Never publish privileged credentials.

## How the roles connect

Backend paths below start at `services/hospital-core-service/`. Frontend paths start at `frontend-command-center/`.

- `config/settings.py:163` and `vite.config.js:7` check the hosted mode. Set `CAREGRID_HOSTED=true` for both. Pair the API setting `CAREGRID_HOSTED_PORTFOLIO=true` with the build setting `VITE_HOSTED_PORTFOLIO=true`. Keep invitation and Mac flags off. A mismatch can leave missing buttons or unreachable actions.
- The hosted seed creates 40 fictional records, with two locked staff accounts each and one locked manager per city. Private startup enables only the assigned nurse and city manager on first setup. Existing rehearsals keep their credentials.
- `core/portfolio.py:9,15,23`, `core/services.py:358` and `core/permissions.py:125` check facility and account scope. `core/views.py:1123,1147` reads city capacity and saves desk changes. The server determines which hospital the account may manage.
- HospitalsPage uses PracticeDirectory for both visitor routes. The practice utility maps stable IDs to directory names for visitors, staff, administrators, OPD receipts and practice trips. Requests always use the underlying fictional record code.
- `core/ambulance.py:78,129,141,153` validates trip changes, limits writes and checks the account. A visitor can have one active request. Assigned staff handle active trips. The city manager sees fleet totals. The API checks state again on every change so a stale click cannot assign the same unit twice.

## Local results and open checks

| Check | Observed result |
|---|---|
| `python manage.py check`, `makemigrations --check --dry-run`, `python manage.py test` on isolated PostgreSQL | No pending model changes. 140 tests passed. See `core/test_hosted_portfolio.py:39,55,83,99,104` for setup, scope, disabled mode and write throttling. |
| `npm test`, `npm run lint`, `npm run build` in both React projects | 167 command center and 15 public portal tests passed. Both lint runs and builds succeeded. |
| Production bundles and configuration | The standard bundle excluded both practice sign-in and trip requests. The interactive bundle included trips and excluded practice sign-in. Both modes rejected eight unsafe backend settings and eight invalid frontend builds. Django and Vite also rejected the portfolio flag without hosted mode. |
| Chromium over local HTTPS at 375 and 1366 CSS pixels | Signup and returning login, separate roles, capacity, bed readiness, feed controls, cancellation, completion, OPD tracking and directory separation passed. The second hospital did not see the request. Receipt lookup used a fixed POST URL with no-store and omitted the anonymous reference from the result. |
| `python manage.py check --deploy` with rehearsal settings | Two warnings remain, `security.W005` and `security.W021`. Review HTTPS across the intended domain before deciding on HSTS subdomains and preload. |

This was a disposable local rehearsal with simulated origins, a test certificate and local PostgreSQL. It did not verify real devices, public certificate trust, Render routing, Neon TLS, persistence after a hosted restart or recovery times.

Before sharing, confirm retirement of the disclosed development password, source reuse terms, dependency advisories, private credentials, proxy identity, logging and abuse controls. The 20-per-minute trip write limit uses process memory. Plan a persistent safeguard before wider access. [DRF throttling limitations](https://www.django-rest-framework.org/api-guide/throttling/)

Hosted changes persist across sessions. Assign an owner and retention date to each exercise. For a clean run use a new empty database, keep the previous workspace private under its retention policy and verify the target before setup. Never reset an existing database to rerun the seed. Test restore, rollback and the walkthrough on the intended host before sharing.

## Interview check

- Why does the visitor see no change until a nurse verifies the bed?
- Why must the API check city and hospital assignments even when React hides the other actions?
- How does ending the ambulance preview differ from sending a practice request?

Suggested commit after review — `feat(portfolio): enable scoped hosted hospital and ambulance workflows`.
