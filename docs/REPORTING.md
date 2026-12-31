# Who changed the hospital figures?

Use [the Mac walkthrough](LOCAL_PORTFOLIO.md) for a fresh disposable exercise. For the private site, follow [the hosted steps](HOSTED_PORTFOLIO.md). All figures refer to practice records.

## Read the visitor screen

| Label | What happened |
| --- | --- |
| Awaiting staff update | The database has sample counts but no qualifying staff bed action. |
| Staff updated beds | Someone saved a bed transition, such as verifying a new ICU bed. This records activity on a bed. It does not certify every bed in the hospital. |
| Staff confirmed beds | A nurse or hospital administrator reviewed the bed list and confirmed its versions. Each bed keeps its original change time. |
| Bed review due | More than 30 minutes have elapsed since the most recent qualifying bed action. The time is still visible. This is a training reminder, with no clinical meaning. |
| Queue activity | A staff queue or receipt action was saved. A desk count change can separately affect the estimate. |
| Last checked | This browser completed a data read. Refreshing does not reset the review reminder. |
| Updates paused | The name stays in search. The public view hides figures, report times and the request action. |

The directory counts waiting receipts for the current server service date in active queues. The training rule is `ceil(waiting × 10 / staffed desks)` minutes. An empty active queue has no wait. If all queues are closed or the feed fails, the estimate is unavailable. The public receipt lookup reports status and position without disclosing staff accounts or internal references.

## Run a shift change

1. **Admin** → **Hospital reports**. Select AIMS Hospital. Check pending beds, paused feeds and the last five recorded staff or admin actions. Account totals reflect enabled practice logins. They cannot tell you who is on duty.
2. **Staff** → **Beds**. If a bed is pending, choose **Show pending beds**. Verify readiness only after both practice checks. Select **All** to find the bed again. If no beds are pending and the counts need review, check the grid and choose **Confirm bed counts**. An incorrect count should be corrected or the public feed paused.
3. **User** → **AIMS Hospital**. Compare the update time and count. The public report contains no account name. Open **Track OPD** only with your own private receipt.
4. **Admin** → **Recent changes**. Match the actor, action and time. The site list prioritizes paused sites and pending checks. The city manager can allocate beds and adjust desks and fleet size only within the assigned city. Staff perform the actual readiness check.

On a conflict, read the latest grid before trying again. The confirmation action compares the submitted bed IDs and versions with the entire current hospital snapshot under row locks. A new bed, changed version or pending check causes HTTP 409. Acknowledgement never changes a bed's state. If a save times out, refresh and check history before retrying.

## Issue a separate practice login

A fresh database starts with the assigned AIMS nurse and Aurangabad city manager enabled. The shared private rehearsal has separately activated nurse and doctor accounts for each hospital and a manager for each city. Restarting the app preserves assignments and passwords. The Mac shortcuts only work with the disposable launcher. City admins cannot grant themselves a staff role.

An authorized operator can manage individual aliases from a private interactive terminal in `services/hospital-core-service` with the intended practice settings active. Verify the database and facility before running any command. The example targets the hosted AIMS simulation. Use a different alias for each person and an independently generated password. Never paste passwords into arguments, chat, screenshots or Git.

```sh
python manage.py practice_staff create sample-hosp-csn-001 team_shift01 --role nurse
```

The prompt asks twice for a password of at least 24 characters. Use `--role doctor` for consultation duties. Check that the account opens only the assigned hospital, then verify the enabled count in the city dashboard. To withdraw that individual login, use the same hospital code and alias.

```sh
python manage.py practice_staff disable sample-hosp-csn-001 team_shift01
```

This disables login and preserves the account and history. The command cannot overwrite an existing alias or manage city, bootstrap or platform administrator accounts. Operator actions are recorded with an operator role. Keep a separate operator access log for personal attribution.

## Implementation and limits

- [Reporting queries](../services/hospital-core-service/core/reporting.py) project successful operational events. Visitor responses contain aggregate timing only. City history uses a fixed set of actions and labels. Login attempts, invitations, patient references, receipt codes and raw metadata are excluded.
- [Permissions](../services/hospital-core-service/core/permissions.py) and [views](../services/hospital-core-service/core/views.py) enforce scope. The audit log is append-only at the application layer. Database operators still have privileged access.
- [Feed changes](../frontend-command-center/src/utils/feedChanges.js) signal visible tabs locally after successful writes. Visible practice dashboards check opaque server revisions every three seconds for bed, queue and desk changes. These counters live in the single web process and advance after commit. The revision endpoint contains no record IDs, usernames or counts.
- [Regular reads](../frontend-command-center/src/hooks/usePracticeFeed.js) continue on focus, when a tab becomes visible and at intervals of about 15 seconds for capacity and five seconds for trips. A restart, sleeping device or network outage can delay updates. With multiple worker processes, replace the in-memory revisions with shared notifications. Avoid relying on a fixed delivery time.
- [The catalogue test](../services/hospital-core-service/core/test_catalogue_workflow.py) uses separate API clients at all 40 simulated hospitals. It checks pending and ready capacity, attribution, outpatient waits, trip progress, city boundaries and denial of access for another hospital. It authenticates the test clients directly. Check the hosted sign-in form separately.
- [Regression tests](../services/hospital-core-service/core/test_reporting.py) cover scope, confirmation conflicts, privacy, commit timing, reminders and account lifecycle. See [the client tests](../frontend-command-center/src/utils/feedChanges.test.js) for change routing.

## Release and recovery

Use a disposable database to rehearse startup and an upgrade. Test a custom-format PostgreSQL dump by restoring it into a **different, empty** database with `pg_restore --exit-on-error --no-owner --no-privileges`. Compare hospitals, wards, beds, queues and account assignments. Check a login and the role boundaries privately. Restrict backup access and keep all dumps outside source control. A practice restore test does not establish a backup of the hosted database.

Keep the previous gated commit and the current database. Deploy only the tested commit to the existing service. Check the revision, `/ready`, `/access`, and denial of unauthenticated API reads. After entry, check `/api/core/healthz` and the AIMS handoff. If a release fails, restore the previous compatible gated build. Follow [the private recovery guide](PRIVATE_REHEARSAL.md). Never reset a shared database to repeat a demo.

## Questions for a walkthrough

- Why does a new pending ICU bed leave both visitor numbers unchanged?
- How can a fresh browser check display a bed report that is due for review?
- Why does the city manager see a staff account while the visitor sees only a time?
