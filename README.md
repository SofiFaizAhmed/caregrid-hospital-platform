# CareGrid

**A city admin adds one ICU bed. When should a visitor see it?**

Only after a nurse checks the bed, equipment and staffing. CareGrid lets three people try that handoff in separate dashboards and see the same saved result.

[Open the private preview](https://caregrid-rehearsal.onrender.com/access) · [Run the local demo](#run-the-local-demo) · [Maintain CareGrid](#maintain-caregrid) · [Read the reporting guide](docs/REPORTING.md)

> **Training simulator.** The directory uses real hospital names and localities. All beds, waits, staff accounts and vehicle movements are fictional. Hospitals do not provide these figures. Use invented details only. CareGrid cannot place a call, dispatch an ambulance or provide emergency care.

*Local walkthrough. On the hosted site, each person signs in separately.*

![Three local CareGrid dashboards after a nurse verified one new ICU bed at AIMS Hospital. The city admin sees the activity history and the visitor sees 5 of 11 beds available.](docs/aims-walkthrough.png)

## Try AIMS Hospital in one minute

Choose **Aurangabad, Maharashtra → AIMS Hospital**. The city has eight directory entries. **Clear filters** shows all 40 across Bengaluru, Chhatrapati Sambhajinagar (Aurangabad), Jammu, Mumbai, New Delhi and Srinagar.

| Step | Who acts | What the other screens show |
| --- | --- | --- |
| 1 | **Admin** previews and adds one ICU bed for a readiness check. | Staff see one pending bed. Visitors still see **4 / 10** on a fresh database. |
| 2 | **Staff** selects **Show pending beds → Verify Ready**, confirms both checks and marks the bed available. | The visitor sees **5 / 11** and the staff update time. The admin sees the account, action and time. |
| 3 | **Staff** issues one outpatient receipt. **Admin** changes staffed desks from one to two. | The waiting count stays at one. The simulated estimate falls from **10 to 5 minutes**. Calling the receipt clears the wait. |
| 4 | **User** sends a practice trip request. **Staff** accepts, starts and completes it. | The user follows progress. The admin sees free vehicles move from **2 / 2** to **1 / 2** and back. |

Repeat the same steps at any of the 40 hospitals. Choose the matching staff account and city admin. Nurses verify beds. Nurses and doctors can handle practice trips. Only the assigned team sees the request.

The numbers above describe one fresh run. A shared rehearsal keeps its saved state. Opening the ambulance preview alone starts a timer. Only **Send practice request** creates a request.

## Run the local demo

Start with a checkout of `main`. The Mac launcher needs Python 3.13, Node.js 22 with npm, and PostgreSQL tools on your path. From the repository root, install the pinned dependencies once.

```sh
python3.13 -m venv services/hospital-core-service/.venv
services/hospital-core-service/.venv/bin/python -m pip install -r services/hospital-core-service/requirements.txt
npm ci --prefix frontend-command-center
```

Start a disposable session from the same folder.

```sh
services/hospital-core-service/.venv/bin/python -B scripts/local_preview.py
```

1. Open [the three-panel AIMS walkthrough](http://127.0.0.1:5186/aims.html) and choose **Run all three**. Each panel signs into the real local app with a different temporary account.
2. For a manual run, open [sign in](http://127.0.0.1:5186/login) in separate browser profiles. Choose the visitor, AIMS nurse and Aurangabad city admin. See the [Mac guide](docs/LOCAL_PORTFOLIO.md).
3. Keep the terminal running. Ctrl+C discards this session. The launcher binds to loopback on ports 5186 and 8016. Anyone with local access can use the shortcuts. Do not expose these ports.

The [hosted exercise](docs/HOSTED_PORTFOLIO.md) uses a separate access key and assigned role credentials. Use the key privately on the entry form, then sign in. The local walkthrough and account shortcuts stay out of the hosted build.

## How the dashboards stay in sync

| Question | Answer |
| --- | --- |
| Who owns the numbers? | Hospital staff maintain bed states and outpatient queues. City admins allocate capacity in their city. Visitors can track their own receipt and practice trip. |
| What does “Last checked” mean? | The browser fetched data successfully. The staff timestamp changes only after a saved staff action. A review reminder appears after 30 minutes without a bed update. |
| What if a number is wrong? | Authorized staff can pause the public feed. Visitors lose the affected counts and request action while the name stays searchable. |
| What if two people edit at once? | The API checks bed versions and locks rows. Conflicting updates require a fresh read. Retrying a bed batch with the same key cannot create it twice. |

React sends changes to Django REST Framework. PostgreSQL stores the operation and its audit event in one transaction. Same-browser tabs receive a refresh signal. Separate visible practice dashboards check for changes every three seconds. Each view reloads its own authorized data. Periodic reads cover missed signals. [Reporting, privacy and recovery](docs/REPORTING.md) explains the limits.

## Find your way around

| Component | Start here |
| --- | --- |
| Visitor, staff and city screens | [React and Redux Toolkit](frontend-command-center/src) · [directory sources](frontend-command-center/src/utils/hospitalDirectory.js) |
| Permissions and saved operations | [Django core](services/hospital-core-service/core) · [reporting logic](services/hospital-core-service/core/reporting.py) |
| Hosting | [Render configuration](render.yaml) · [Docker build](Dockerfile.preview) · [private setup and rollback](docs/PRIVATE_REHEARSAL.md) |
| Earlier standalone client | [Public status portal](public-status-portal) |
| Automated checks | [GitHub Actions](.github/workflows/ci.yml) · [reporting tests](services/hospital-core-service/core/test_reporting.py) · [all 40 hospital handoffs](services/hospital-core-service/core/test_catalogue_workflow.py) |

## Maintain CareGrid

The full application and guides are on `main`. Render serves the private website from [`preview/private-rehearsal`](https://github.com/SofiFaizAhmed/caregrid-hospital-platform/tree/preview/private-rehearsal) with manual deployments. Merging to `main` runs automated checks. The last rehearsal version covered by these guides is [`48c9259`](https://github.com/SofiFaizAhmed/caregrid-hospital-platform/commit/48c9259ac5d6a3e8c88a029ff5cfd9c702bc0dc5).

| Task | Guide |
| --- | --- |
| Check free hosting, diagnose a 502 or practise database recovery | [Maintenance handbook (PDF)](docs/CareGrid-Maintenance-Handbook.pdf) · [Private service runbook](docs/PRIVATE_REHEARSAL.md) |
| Record a check, release or incident | [Blank fillable maintenance log (PDF)](docs/CareGrid-Maintenance-Log.pdf) |
| Verify a change across all three roles | [Local walkthrough](docs/LOCAL_PORTFOLIO.md) · [Hosted walkthrough](docs/HOSTED_PORTFOLIO.md) · [Reporting](docs/REPORTING.md) |
| Review local configuration and access | [Environment and secrets](docs/ENVIRONMENT_AND_SECRETS.md) |

Download the log before filling it in. Keep completed copies, credentials, account lists and database backups outside this public repository.

## Verify a change

Run `npm test`, `npm run lint` and `npm run build` in each frontend after its dependencies are installed. For Django, use a separate disposable PostgreSQL environment as in the CI workflow. In `services/hospital-core-service` run `python manage.py check`, `python manage.py makemigrations --check --dry-run` and `python manage.py test core`.

Before a release, repeat the AIMS exercise, check a second hospital cannot see its trip and confirm that a paused listing hides the figures. Compare the deployed commit in Render with the tested revision before investigating a mismatch.
