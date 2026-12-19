# Consultation reports and follow-ups

The voice briefing can call a doctor before a visit. After the visit, configure a
separate Bolna agent to ask the doctor for the consultation summary, prescribed
medications with exact instructions, next steps and follow-up date. Ask the
doctor to confirm the captured report and date before ending the call. The
system records the doctor's instructions and schedules the patient check-in.

## Built-in flow (Bolna agents)

1. **Doctor Debrief** (`BOLNA_DEBRIEF_AGENT_ID`, "MediMitra - Doctor Debrief
   (Post-Visit)"). Clinic posts `POST /debriefs` to voice
   `DEBRIEF_AFTER_MINUTES` (default 30) after the visit starts, or when the
   doctor taps "Call me now to record my advice" on the dashboard. Voice
   calls the test doctor with `{booking_id, patient_name, patient_language,
   brief}`; the patient name is the Telegram first name.
2. Voice polls the call. Extractions `instructions`, `doctor confirmed` and
   `followup in days` (created by `voice/scripts/setup-extractions.js`).
   Without a confirmed read-back the debrief is `needs_review` and nothing
   reaches the patient. A confirmed one is saved with `DOCTOR_MEMORY_TOKEN`
   as a follow-up job due at 10:00 IST that many days after the visit, or as
   a doctor note when no date was given.
3. **Telegram** polls `GET /debriefs/:bookingId` from the visit time for two
   days and sends the patient the confirmed instructions and follow-up date.
4. **Patient Follow-up** (`BOLNA_FOLLOWUP_AGENT_ID`, "MediMitra - Patient
   Follow-up (Doctor's Instructions)"). The worker (`FOLLOWUPS_ENABLED=1`)
   calls when the job is due, with `patient_name`, `doctor_name`,
   `booking_id`, `concern` and `instructions`, the variables its prompt uses.
   Without `FOLLOWUP_RECIPIENTS_FILE`, live mode calls only
   `TEST_PATIENT_PHONE`. Extractions `understood instructions`, `warning
   signs reported`, `warning details` and `patient questions` are saved on
   the same encounter; warning signs are marked CLINICIAN REVIEW NEEDED.

`start-demo.js` sets `DOCTOR_MEMORY_TOKEN` and `FOLLOWUPS_ENABLED`. Debriefs
and in-flight follow-up calls live in voice's memory unless
`DEBRIEF_STATE_FILE` is set; Telegram's watches stop when `web` restarts.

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
The current worker queues calls; a follow-up completion webhook and automatic
response persistence still require integration.
