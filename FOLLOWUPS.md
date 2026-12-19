# Consultation reports and follow-ups

## Telegram loop: summary, doctor call, visit notes, check-in

1. When the patient confirms (or corrects) the summary on Telegram, it is on
   the doctor page straight away under **Not booked yet**, booked or not. The
   bot posts it to the doctor's Telegram chat (`DOCTOR_TELEGRAM_IDS` in
   `web/.env`) and voice calls the doctor (Briefing agent, `TEST_DOCTOR_PHONE`)
   with it, once per intake. A booking still gets the brief 10 minutes before.
2. After the visit the doctor sends `/callback N` (N from the message or
   `/patients`) or taps **Call me for visit notes** on the page. Bolna's Doctor
   Debrief agent calls the doctor for the diagnosis, medicines, days and the
   follow-up interval, reads them back, and the confirmed notes go on the
   patient's record and to the patient on Telegram. The doctor gets a copy.
3. On the follow-up day the patient gets a Bolna check-in call (live, needs
   `BOLNA_FOLLOWUP_AGENT_ID`) and a Telegram check-in (better, same, worse).
   Both answers go on the record; the doctor chat gets the Telegram answer and
   a warning when the patient feels worse. For a demo set
   `FOLLOWUP_DAY_MINUTES=1` in `voice/.env` so 3 days becomes 3 minutes.

`CALL_ONLY_TO` now limits every call voice places. Bot state for these steps
is in `web/.handoffs.json` (git-ignored, synthetic data only).

## From the booking to the doctor’s call

Start with `VOICE_MODE=mock node start-demo.js`. Create an appointment in the
patient portal or use **Create sample visit** in the [doctor workspace](http://127.0.0.1:3002/doctor).
The clinic displays the booking summary immediately. Matched bookings use the
patient-confirmed Telegram summary or the intake report from the same encounter.
Missing summaries block the call. The spoken brief is limited to 1,000 characters.

| Action | Command from the repository root |
|---|---|
| Request the pre-visit briefing early | `node doctor-call.js --brief BOOKING_ID` |
| Finish the visit and call the doctor now | `node doctor-call.js BOOKING_ID` |
| Read post-visit status without dialing | `node doctor-call.js --status BOOKING_ID` |

Omit the ID when there is just one authorized visit. With more than one visit,
copy the booking ID from **Visit details**. Use the same `CLINIC_PORT` as the
launcher. The command uses the local demo credential only in a demo workspace.
For other deployments export `DOCTOR_MEMORY_TOKEN` for the authorized clinician.

The automatic briefing runs 10 minutes before the scheduled start. The
automatic debrief uses the scheduled end, estimated as the start plus
`DEBRIEF_AFTER_MINUTES` (30 by default, set in the shell or `clinic/.env`).
The timer cannot detect an overrun, cancellation or no-show on an external
calendar. Use the command or **Finish visit and call me** to signal an early
finish. The clinic checks matched bookings every 30 seconds. Keep services
running. A restored visit can catch up a missed debrief within an hour.
After that, use the command. Repeated requests for a queued call reuse its
booking ID and never intentionally redial it.

## Bolna configuration

Use only consenting test numbers and synthetic appointments. All doctors in
the demo share `TEST_DOCTOR_PHONE`. Set `BOLNA_API_KEY`, `BOLNA_INTAKE_AGENT_ID`,
`BOLNA_BRIEFING_AGENT_ID`, `BOLNA_DEBRIEF_AGENT_ID`, `TEST_PATIENT_PHONE` and
`TEST_DOCTOR_PHONE` in the private `voice/.env`. Check the configured numbers,
then start `VOICE_MODE=live node start-demo.js` **before** booking. Live mode
can use Bolna credit. The launcher separates mock and live state by default.

1. The Briefing agent receives `booking_id` and `brief`. The Doctor Debrief
   agent receives the same context plus `patient_name` and `patient_language`.
   Its prompt should check privacy, identify the case, ask what the doctor
   advised, collect next steps and the follow-up interval, then read them back.
2. Voice polls Bolna for `instructions`, `doctor confirmed` and `followup in days`.
   Verify the fields with `voice/scripts/setup-extractions.js` before testing.
   Voicemail, missing confirmation, empty instructions and uncertain dispatch
   require review. Check the booking and Bolna history before further action.
3. Confirmed instructions are saved on that encounter. A follow-up interval
   schedules a job at 10 am IST that many days after the visit. Without a date
   the system saves just the doctor note. A temporary save failure stays in
   `saving` and retries the same write. The workspace shows the saved outcome.
4. For a Telegram booking, the bot watches for the confirmed instructions
   until two days after the visit. Restarting web stops its in-memory watches.
   Optional patient calls require `FOLLOWUPS_ENABLED=1` and
   `BOLNA_FOLLOWUP_AGENT_ID`. The worker records the patient's reply and flags
   warning signs on the same encounter. With no `FOLLOWUP_RECIPIENTS_FILE`,
   it uses only the consenting `TEST_PATIENT_PHONE`.

The launcher supplies a private `DOCTOR_CALL_SECRET` shared between services.
For separate services, set the same secret in clinic, voice and the Telegram
watcher. Configure the clinic and voice service with a scoped
`DOCTOR_MEMORY_TOKEN`, `MEMORY_URL`, `MEMORY_TOKEN` and `MEMORY_PATIENT_ID`.
Use separate private files per mode for `CLINIC_VISITS_FILE` in clinic and
`DEBRIEF_STATE_FILE` and `BRIEFING_STATE_FILE` in voice. These files contain
sensitive data. Run one instance of each service on loopback. Demo credentials
are publicly known and unsuitable for real patient data.

To rehearse without real calls, run `node memory/integration-check.js` and
`node voice/scripts/demo-flow.js`. Both force mock voice and isolated records.

## Integration (external webhook)


The consultation callback at `POST /callbacks/consultation` accepts
`{"executionId":"..." }` with a bearer `DOCTOR_CALLBACK_SECRET`. It retrieves
the completed Bolna execution and reads extraction fields named
`instructions`, `followup_due_at` (ISO 8601 with timezone), `language`
(en, ta, te, hi or kn), and `doctor_confirmed` (yes). Missing confirmation
returns 422 for human review. Configure the Bolna extraction fields and
deliver the callback after completion.

Set `DOCTOR_EXECUTIONS_FILE` to a private JSON file mapping the execution ID
to `{"patientId":"...","encounterId":"...","doctorId":"..."}`. Populate it
from the verified booking when dispatching the doctor call. The callback
requires `DOCTOR_MEMORY_TOKEN` with doctor access to that patient and
`MEMORY_URL`. This binding and provider webhook deployment require operator
integration. The current briefing does not populate the file automatically.

The memory service persists the note and follow-up job in SQLite. The patient
language preference is saved when an intake with a patient ID reaches voice.
The latest saved preference takes precedence when a job is created. Context
reads include the saved language.

For dispatch, set `FOLLOWUPS_ENABLED=1`, `BOLNA_FOLLOWUP_AGENT_ID` and
`FOLLOWUP_RECIPIENTS_FILE` in the voice service. The private file maps
patient IDs to `{"phone":"+...","consent":true}`. Live dispatch also requires
the existing live Bolna configuration and a voice memory credential scoped
to the patient. The worker polls every 30 seconds, claims due jobs and sends
instructions and language to the follow-up agent. Configure that agent to ask
about symptom progress, medication questions and clinician-directed next steps.
Escalate concerning answers to a clinician. A queued call indicates provider
acceptance. Failed or unknown dispatches require review before any retry.

## Cross-channel identity

Memory is durable for a given patient ID. Telegram currently derives its own
ID from the chat and the web creates its own ID. Link verified Telegram,
web and phone identities to the same patient ID before expecting continuity.
Use the saved language when starting subsequent conversations and configure
the agent's speech provider for each language. The current Telegram interface
still asks for a language each session and needs enrollment and preference
read integration to default automatically.

## Rehearsal

Use synthetic records and controlled phone numbers. Submit a confirmed report
with a future due time, restart memory, and check the patient context and
language. Set a near-future due time in a test encounter and observe the worker
claim once. Replay the callback and verify the same job is returned. Check
that an unconfirmed report and an unlinked execution fail. Test Tamil, Telugu,
Hindi and English with the configured speech providers. Confirm the follow-up
response is saved to the same encounter through the intake update endpoint.
Voice polls in-flight patient calls while running. Those patient call watches
are in memory and are lost on restart.
