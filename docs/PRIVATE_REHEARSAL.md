# Private CareGrid rehearsal on Render and Neon

Use this branch's `render.yaml` and `Dockerfile.preview` for a single web service. Keep the legacy static site and Mac launcher out of this deployment. A web address exposes the access form and a minimal `/ready` response. Django protects React, signup, public data and all other API routes. This is an application password on an internet-facing service. It does not create a private network.

## Maintain an existing service

The application source and guides are available on `main`. The [Render configuration](../render.yaml) pins the private service to `preview/private-rehearsal` with automatic deployments off. Keep the service branch in place after merging. A change to `main` runs [CI](../.github/workflows/ci.yml). Publishing a new build is a separate, manual action.

For routine checks, compare the deployed revision in Render with the intended commit. Use the checks in step 6 below. Keep the current service, database and sign-ins. Section E of the [maintenance handbook](CareGrid-Maintenance-Handbook.pdf) covers interruptions, backups and isolated restores. Keep any completed [maintenance log](CareGrid-Maintenance-Log.pdf) private.

## Set up a new rehearsal

1. Confirm the intended personal workspaces are free and have enough capacity. Check billing before creating resources. Render can charge overages on accounts with a payment method. Use a free workspace without paid overages. [Render Free](https://render.com/docs/free) · [Neon plans](https://neon.com/docs/introduction/plans)
2. Create an empty Neon Free project exclusively for this rehearsal. Choose PostgreSQL 16 and Singapore to match the web service when available. Keep the direct maintenance connection and the pooled runtime connection private. Enable `sslmode=verify-full` and use system trust roots on both. [Neon TLS](https://neon.com/docs/connect/connect-securely)
3. Select the source branch `preview/private-rehearsal` and verify the revision. This container requires a fresh database named `caregrid_rehearsal`. On first start, `initialize_rehearsal` runs migrations, seeds the practice hospitals and unlocks only the nurse assigned to the AIMS Hospital simulation and the Aurangabad city manager. It does this in one database transaction. If it fails, inspect the error and check the database target before retrying. On an existing 15-site rehearsal, startup adds 25 missing practice sites and locked staff profiles once. It preserves existing records and passwords. Subsequent starts check for missing practice slots. Review future migrations separately.
4. For Render choose **New → Blueprint**, select this repository and branch, and inspect the plan. Expect one free Docker web service in Singapore, no disk and no Render database. Stop on any existing service name collision, paid item or unintended change. Turn off automatic Blueprint sync. The service also disables automatic deploys. [Render Blueprint reference](https://render.com/docs/blueprint-spec)
5. Supply five values privately at first setup. Use the direct Neon connection with certificate verification for the small single-process service and its transactional first start. Set `DATABASE_URL` to that connection. `DJANGO_SECRET_KEY` is a new random server-only value of at least 50 characters. `CAREGRID_PREVIEW_KEY` is a different random value of at least 32 characters, given only to approved testers. Set `CAREGRID_NURSE_PASSWORD` and `CAREGRID_CITY_PASSWORD` to separate random values of at least 24 characters each. The associated usernames are `nurse_sample-hosp-csn-001` and `admin_chhatrapati-sambhajinagar-mh`. Transfer these two initial passwords to a password manager and remove the two variables after initialization. To change an existing password use the private Django `changepassword` procedure. Keep all secrets out of Git, browser build arguments, URLs, logs, tickets and screenshots. The only declared build argument is Render's public hostname. [Render Docker builds](https://render.com/docs/docker)
6. Verify the deployed revision and open its actual HTTPS link in a new private browser window. Confirm that `/login` redirects to `/access`, a new unauthenticated request to `/api/core/public/cities` returns 403 and the access form loads without assets from the app. `/ready` is only a process check. After entry, check `/api/core/healthz` for database connectivity. Test real certificate validation, browser origin, cookie flags, logs, backups and recovery before inviting anyone.

## Test the handoff

Use separate browser profiles. Enter the preview key in each, then choose **User**, **Staff** or **Admin** at sign-in. The key cannot grant a role. Follow the [Aurangabad walkthrough](HOSTED_PORTFOLIO.md) on desktop and phone. Confirm the same bed number reaches the nurse, the counts rise after verification, the private OPD receipt changes status and the ambulance returns to the fleet. Confirm that a different hospital cannot see the request. Use fictional details only.

The access cookie lasts up to four hours. Sign out of the role and close the private browser window when done. If entry expires, return to `/access` and sign in again. Rotating the preview key invalidates old access cookies after restart. For withdrawal of an individual account, also revoke its access and check existing sessions.

## Stop and recover

Suspend the web service immediately on a role mismatch, exposed secret or unexpected cost. Check for pending trips before a planned shutdown. Restore a known compatible **gated** build and its matching settings. Keep the service suspended if no gated version is known to work. Restore data only to a new isolated database and verify scope there before switching. Never roll back this private rehearsal to the unprotected static site. Keep the database private and agree a deletion date with its owner.

## Evidence and review

- `services/hospital-core-service/config/preview_settings.py` requires a separate preview key, a built frontend and the hosted security settings. `config/preview.py` in the same service verifies the signed browser cookie before handing a request to the app.
- `python manage.py test core.test_private_preview` checks protected routes, CSRF, key changes, expiry, the file allowlist and the separate role login. The Django test database must be disposable.
- A local container and browser rehearsal cannot confirm billing, provider routing or hosted recovery. Record those results separately.

Review questions for the developer

- Why does opening the preview still require a staff account to assign an ambulance?
- What would be exposed if only the React sign-in page checked the key?
