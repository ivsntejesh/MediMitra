# Voice service (B)

Run `npm install` and `npm start` on Node 20.19 or newer. The service runs on
127.0.0.1:3001 and implements contract v1. `npm test` runs it against a fake
Bolna API and a fake clinic; it places no calls.

## Modes

`VOICE_MODE=mock` (default) simulates calls. Text intake replaces pending mock
intake for the same ID. Briefings deduplicate by booking ID.

`VOICE_MODE=live` places real calls through Bolna, only to `TEST_PATIENT_PHONE`
and `TEST_DOCTOR_PHONE`. Copy `.env.example` to `.env` and fill in the Bolna
API key, the intake and briefing agent IDs and the two consenting test numbers.
For separate live services set the same `DOCTOR_CALL_SECRET` in clinic, voice and
the Telegram watcher. The integrated launcher supplies this automatically.
Set `BOLNA_DEBRIEF_AGENT_ID` for the [post-visit doctor callback](../FOLLOWUPS.md).
The CLI, dashboard and scheduled timer use the same booking ID.

| Route | Live behaviour |
|-------|----------------|
| `POST /intakes` consent true | `POST /call` with the Intake agent, `user_data` `{intake_id, concern, details, language}` and `agent_data.language`, so the call opens in the patient's chat language. Returns 202 `pending/live`, or 502 `call_not_started`. Retrying the same ID does not redial unless the last call failed. |
| `GET /intakes/:id` | Checks `GET /executions/{id}` (at most every 1.5 s). Waits for `completed`, not `call-disconnected`. Unanswered, busy, voicemail or a call with no summary returns `failed` with a reason. Never fills in answers. Gives up after 10 minutes. |
| `POST /intakes` consent false | Text mode, no call. |
| `POST /briefings` | One call per `bookingId` with the Briefing agent, `user_data` `{booking_id, brief}`. Returns 202 `queued/live`. A definite Bolna error can be retried; if Bolna's answer was lost the booking is never redialed (`briefing_status_unknown`). |

Live mode polls Bolna, so port 3001 stays on loopback. Only the `/tools/*`
routes need a public HTTPS address, and only if the agent books during the call.

## Bolna extractions (Intake agent)

Add these in the agent's Extractions tab. Category names don't matter; names
are matched ignoring case and spaces:

- `summary`: the confirmed read-back in English, facts only. Required: without it the intake fails.
- `unknowns`: comma-separated things still unknown, or "none".
- `corrections`: what the patient corrected during read-back.
- `possible emergency`: yes/no. Returned to A as `possibleEmergency: true`.

## Doctor questions → patient on Telegram (Briefing agent)

When the doctor asks something on the briefing call that the brief does not
answer, the agent says it will ask the patient, and reads the questions back
before hanging up. `node --env-file=voice/.env voice/scripts/setup-extractions.js`
creates this on the Briefing agent (safe to rerun):

- `doctor questions`: every question the doctor asked about the patient that
  the brief could not answer, rewritten as a short, plain-language question
  to the patient, one per line. "none" if there were none.

| Route | Behaviour |
|-------|-----------|
| `GET /briefings/:bookingId` | `{status, questions, answers}`. `pending` until the call is `completed` and extracted (checks Bolna at most every 15 s), then `complete` (up to 5 questions, possibly none) or `failed` (unanswered, voicemail, dial uncertain). In mock mode the simulated doctor asks about each item in the brief's `Unknown:` list. |
| `POST /briefings/:bookingId/answers` | `{answers: [{question, answer}]}`; questions must be ones the doctor asked. Each answer is saved to the patient's record under the booked intake (`savedToRecord`), so it shows in the doctor's context. The same answer again is not re-saved. |

The Telegram bot watches every booking it makes (or sees made during a call)
until two hours after the visit, and asks the patient each question once
they are not mid-conversation, with "I don't know" / "Skip" buttons. The
watch lives in memory, so restarting `web` stops it. The briefing runs ten
minutes before the visit, so the doctor's dashboard "brief now" trigger gives
the patient more time to answer.

## Booking during the call

`/tools/slots` and `/tools/book` let the Intake agent book through C instead
of Cal.com directly, so call bookings get C's slot checks, doctor dashboard
and ten-minute briefing. They accept only intake IDs this service started and
need `Authorization: Bearer $VOICE_TOOLS_SECRET`. Use
`bolna-booking-tools.example.json` for the agent's custom functions, with the
public URL and secret filled in. After a call booking, `GET /intakes/:id`
includes `booking`, so A can skip its own booking step.

Doctor matching tools are described in [DOCTOR_MATCHING.md](DOCTOR_MATCHING.md).

## Scheduled callbacks (Cal.com → Bolna)

A patient picks a time and the Bolna agent calls them at that slot with the chat
context. Cal.com is polled every 30 s, so no public webhook is needed.

Setup on Cal.com: create a 15-minute event type "MediMitra callback", add a
required **Attendee phone number** booking question (or use the "Attendee phone"
location), copy its ID into `CAL_CALLBACK_EVENT_ID` and its public link into
`CAL_BOOKING_URL`. Create an API key under Settings > Developer and put it in
`voice/.env` as `CAL_API_KEY`. The call sends `user_data` with `intake_id`,
`concern`, `details`, `language` (the variables the Patient Intake agent prompt
already uses as `{intake_id}` etc.), plus `patient_name` and `scheduled_for`.

Endpoints (also reachable from web/ as `/voice/...`):

- `GET /scheduled-calls/slots` → `{slots:[ISO start, ...]}` next 3 days
- `POST /scheduled-calls` `{intakeId?, start, phone (E.164), name?}` → books on Cal.com and arms the call
- `GET /scheduled-calls/link?intakeId=...` → public booking URL that carries the intake ID
- `GET /scheduled-calls` → calls with `state` scheduled / dialling / queued / completed / failed / cancelled (phone masked). After dialling, voice polls Bolna `GET /executions/{id}` every 5 s; on `completed` it adds `summary`, `unknowns`, `possibleEmergency` and `booking` (if booked during the call) and saves the summary to memory for the intake's patient. Mock mode completes at once with a "Simulated call." summary.
- `POST /scheduled-calls/poll` → poll Cal.com now (for demos)

At the slot start the booking is re-read; cancelled or moved bookings are not
dialled. `VOICE_MODE=mock` logs instead of calling Bolna. `CALL_ONLY_TO` limits
which numbers can be dialled.

## Emergency

`GET /emergency` returns 108, 112 and an optional partner line (`EMERGENCY_PARTNER_*`)
with `tel:` links; `GET /emergency/page` is a tap-to-call page. Nothing books an
ambulance: no public India ambulance API exists that we can call.
