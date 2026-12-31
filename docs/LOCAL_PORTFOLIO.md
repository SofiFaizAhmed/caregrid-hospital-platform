# CareGrid on your Mac

Visitors can search once and see a selected hospital's name, sample beds, a sample OPD wait and a practice ambulance button together. All numbers, staffing, logins and actions are invented for this local exercise. Directory links refer to the source of the names and localities only. No hospital has supplied live availability. No ambulance is contacted.

## Open or restart the preview

Open [Hospitals](http://127.0.0.1:5186/hospitals) or [Sign in](http://127.0.0.1:5186/login). Use this exact address. An older preview on port 5184 uses different accounts and screens.

If the browser cannot connect, open Terminal in the project root and run the following command with the existing Python environment, PostgreSQL tools, Node and frontend dependencies installed.

```sh
services/hospital-core-service/.venv/bin/python -B scripts/local_preview.py
```

Wait for Vite to say it is ready. Leave Terminal running. The app uses ports 5186 and 8016 on this Mac and a new PostgreSQL cluster in a private temporary folder. Ctrl+C stops a foreground launch and discards that run's accounts and data. Reload any old tabs after restarting. The normal production build retains separate views and requires authorized credentials.

## One-minute AIMS demo

Open [the AIMS walkthrough](http://127.0.0.1:5186/aims.html) and choose **Run all three**. The panels use the regular local screens and the same disposable database. Choose **Pause** to discuss an action. Try **ICU bed**, **OPD queue** or **Ambulance** separately after the run. Each repeat uses the current state. Restart the launcher for the original numbers.

[Reporting and review](REPORTING.md) explains staff confirmations, city history, delayed updates and the visitor labels.

## Sign in

Use a separate browser profile for each role. Open [Sign in](http://127.0.0.1:5186/login). Practice dashboard buttons work immediately. Anyone who can reach the preview on this Mac can use the sample accounts. Keep the preview private. Never forward these ports.

| Tab | What to select | Task |
|---|---|---|
| User | Open visitor dashboard | Search for AIMS in Aurangabad, Maharashtra |
| Admin | Aurangabad → Open city dashboard | Choose AIMS Hospital and review capacity |
| Staff | Aurangabad → AIMS Hospital → Nurse → Open nurse dashboard | Verify beds, issue receipts and manage practice requests |
| Staff | Aurangabad → AIMS Hospital → Doctor → Open doctor dashboard | Open the AIMS doctor workspace |

For your own fictional public account choose User → Create Account. To return, select Sign in with password. The server looks up your actual role even if you select another tab. A restart removes accounts created in the disposable database.

The default launcher keeps generated passwords in memory. For a manual password-form test only, a fresh launch with `--password-helper` also creates an owner-only temporary file. The optional `scripts/Copy CareGrid Password.command` accepts `visitor`, `nurse_csn01`, `doctor_csn01` or `admin_csn` for the examples above. Clear the clipboard after use and stop that preview when finished. Never share the file or credentials.

If the account selector is missing, check the port. If the API is unavailable, check the Terminal window before retrying. If the hospital list has no matches, select Clear filters. Location is optional. Choose Use my location and confirm a supported city, or choose a city yourself. No precise device position is needed to search manually.

## Try the handoff in one minute

1. As the visitor choose Aurangabad, Maharashtra and search for AIMS. On a fresh launch the AIMS row shows ICU 4/10, HDU 5/10 and General 18/40. The dark band sums the whole city even during a name search.
2. As the city admin choose AIMS Hospital. Change Staffed OPD desks from 1 to 2 and select Save desks. The visitor should see **No one waiting** and **2 desks** until a receipt joins the queue. If a different admin updated it first, refresh capacity and review the change.
3. Select the ICU ward and quantity 1. Select Preview Beds, then Add Beds for Readiness Check. Record the new bed number. The public ICU count stays 4/10 while the bed is pending.
4. As the AIMS nurse open Beds → Awaiting Check. Select Verify Ready for the same bed, tick both confirmations for this practice bed and select Mark Bed Available. Check the visitor row for 5/11. Visible dashboards check for changes every three seconds. Allow a full 15-second refresh if a signal is missed. Both numbers rise because one new bed became operational.
5. Under OPD Queue → General Medicine OPD, use a made-up reference and Issue Token. One waiting receipt at two desks gives a five-minute estimate. Privately copy the receipt's tracking code. As visitor choose Track OPD → Track Token using that code. The queue number and intake reference do not grant access. As nurse select Call Next Patient with that receipt first in line. Watch Waiting change to Called and select Clear. With no other waiting receipts, the directory now shows **No one waiting**.

## Try the ambulance preview

Choose Aurangabad, Maharashtra → AIMS Hospital → Preview ambulance. A practice call opens immediately. Check the hospital name and masked number, then wait for the simulated connection and the elapsed time. Select End call or press Escape to return to the same result. Try another hospital to see its own practice line.

Opening the timer alone leaves staff and admin dashboards unchanged. No call, microphone access, real notification or vehicle dispatch occurs. Only a separate, explicit practice request changes the local database.

### Show the ambulance handoff

Use the accounts above in separate browser profiles. Each hospital starts with two sample vehicles. Visible screens check for changes every five seconds.

1. Admin → select AIMS Hospital → Practice ambulances. The starting count is 2/2 free. To try a smaller fleet, set Fleet size to 1 and click Save fleet.
2. Signed-in visitor → AIMS Hospital → Preview ambulance → Send practice request. The dialog closes and the tracker shows Waiting for staff. Guests can see only the timer. Visitors may cancel while waiting and can have one active request at a time.
3. Nurse or doctor at AIMS → Practice ambulances → Accept & assign. The first free practice unit is assigned. The visitor sees Vehicle assigned, and the admin sees one fewer free vehicle. Other hospitals cannot take the request.
4. Staff → Start journey → wait for On the way on the visitor screen → Complete trip. The visitor sees Trip completed and the vehicle becomes available again. The admin sees only summary counts for the selected hospital.
5. If all vehicles are busy, existing requests can wait. If a hospital has zero vehicles or its feed is paused, it cannot take new practice requests. After an error, refresh status before retrying. Busy units cannot be removed from the fleet.

In `services/hospital-core-service/core/ambulance.py`, Django checks the signed-in account and locks the hospital record while assigning a vehicle. The constraints in `core/models.py` prevent two active requests for the same visitor or two assignments to the same vehicle. The exercise is disabled unless the local launcher enables it. `frontend-command-center/src/components/PracticeAmbulance.jsx` displays the role-specific actions, and `frontend-command-center/src/hooks/usePracticeTrips.js` refreshes their status.

In `frontend-command-center/src/components/PracticeDirectory.jsx`, clicking the button opens the dialog and passes the selected hospital name and a masked number from `frontend-command-center/src/utils/practice.js`. The number comes from the full directory, so a search cannot change it. `frontend-command-center/src/components/AmbulanceDemoModal.jsx` advances the display with a short delay and runs a timer while open. Closing the dialog clears both timers and returns focus to the button. `frontend-command-center/src/components/AmbulanceDemoModal.css` controls sizing and contrast.

For review, run `npm test`, `npm run lint` and `npm run build` in `frontend-command-center`. The number checks are in `src/utils/practice.test.js` and the call safeguards are in `src/utils/publicUiLayout.test.js`.

Suggested commit message for the call change — `feat(portfolio): preview a masked ambulance call for the selected hospital`.

## Where the code lives

- `scripts/local_preview.py` builds the temporary database and accounts. It creates a nurse, doctor and General Medicine queue per hospital, plus one administrator per city.
- `frontend-command-center/src/pages/LoginPage.jsx` provides the local account selector. Django checks the account and decides what it can do. Selecting a tab alone grants nothing.
- `frontend-command-center/src/components/CityCapacity.jsx` sends the selected hospital and change to Django. `services/hospital-core-service/core/permissions.py` checks city and hospital scope. `services/hospital-core-service/core/views.py` reads capacity and checks desk changes. `services/hospital-core-service/core/services.py` handles the bed and queue changes.
- `frontend-command-center/src/components/PracticeDirectory.jsx` displays the selected city and hospital rows. `frontend-command-center/src/hooks/usePracticeFeed.js` checks for updates, cancels replaced requests and ignores old replies. Without that check a late reply could undo the newest display.
- `frontend-command-center/src/utils/practice.js` matches hospital IDs and names before displaying sample data. `frontend-command-center/src/utils/practiceSites.js` contains approximate map centres from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Distances are straight-line estimates. GI-ONE Hospital and Municipal Hospital in Kamathipura have no confident map match and stay unranked.
- `services/hospital-core-service/core/test_city_capacity.py` covers scope and desk changes. `frontend-command-center/src/utils/practice.test.js` checks directory coverage, account choices and matching.

The practice estimate counts waiting receipts in active queues for the current service date. Each contributes ten simulated minutes divided across staffed desks, rounded up after summing. An empty active queue shows **No one waiting**. A site without an active queue has no estimate. The calculation has no clinical meaning.

## Learning check

- Why should both ICU numbers stay the same until a nurse verifies the new bed?
- If someone changes the selected hospital in their browser, where does the server check their permission?
- Why should missing map coordinates leave a hospital unranked?
- What stops a timer from a closed call from updating a later preview?
- What changes after Send practice request that does not happen when opening the timer?
- Why does Django check a vehicle again when a second staff member clicks Accept & assign?

## How the practice buttons work

`frontend-command-center/src/components/PracticeLogin.jsx` holds the choices on screen. Changing city resets the hospital so an old selection cannot follow you. `src/utils/practice.js` in the same app resolves those choices to a fictional account. `src/pages/LoginPage.jsx` starts the same sign-in process as the password form. `src/store/authSlice.js` and `src/services/api.js` ask Django for the account profile before opening a workspace.

Only `scripts/local_preview.py` registers the shortcut, after checking the temporary database. The launcher matches one generated account in memory and uses the regular login checks. Without that boundary, a shortcut could grant privileged access in another environment.

- Why does changing city clear the previous hospital selection?
- Why does a public password entered under Staff still open the public page?

Suggested next commit — `feat(auth): simplify disposable sign-in and guard hosted settings`.
