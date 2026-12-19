# B handoff — Bolna doctor matching

Bolna calls three ordinary HTTP custom functions on B's voice service. The
voice bridge calls the shared service's matching endpoints, which also expose
MCP tools. Bolna does not connect directly to MCP.

```
Bolna custom function
  -> HTTPS /tools/match-doctors
  -> memory /v1/doctor-match -> rank mock doctors
  -> HTTPS /tools/check-availability
  -> memory /v1/doctor-availability -> query only signed shortlist
```

## Setup

Run `node start-demo.js` from the repository root. The local voice service is
on port 3001 and shared service on 3003. The launcher sets a synthetic
`VOICE_TOOLS_SECRET` for local testing. For Bolna, deploy the voice service
behind a public HTTPS reverse proxy. Set `VOICE_TOOLS_SECRET` to a strong
random secret and `MEMORY_URL`, `MEMORY_TOKEN` to the private shared service
and an authorized voice credential. Keep secrets out of prompts and Git.
The existing memory server binds to loopback, so use a private network proxy
or colocate the processes. Configure HTTPS and rate limiting at ingress.
Local demo tokens are unsuitable for deployment.

Use `voice/bolna-matching-tools.example.json` as the `api_tools` object in the
conversation task's `tools_config`. Replace the URL and secret placeholders.
The example follows Bolna's custom_task function definitions. If configuring
in the dashboard, add each custom function using its definition and HTTP
settings. Verify the payload and secret header in a test call.

## Conversation flow

1. Collect a brief concern, preferred doctor language, optional budget and
   video/in-person preference. Ask for a city for in-person visits.
2. Call `@match_doctors`. Present up to three results with fees. If the
   caller changes their budget or preferences, call it again.
3. On `matched`, pass the returned `shortlistToken` unchanged to
   `@check_doctor_availability`. Only those doctor IDs reach the calendar
   adapter. Present available times with an explicit timezone.
4. On `no_matches` or `needs_clarification`, ask which constraint can change.
   On `urgent_review`, pause routine booking and direct the caller to
   immediate local emergency help. Never claim the tool has ruled out an
   emergency. Escalate uncertainty to a human clinician.
5. After the caller explicitly confirms a doctor and time, call
   `@book_matched_doctor`. The voice bridge sends the selection to C's
   `/matched-bookings` route. Only say the appointment is confirmed after
   receiving `status: confirmed`. On `slot_unavailable`, refresh availability
   and ask the caller to choose again. On a timeout, retry the same selection.

## Local examples

```bash
curl http://127.0.0.1:3001/tools/match-doctors \\
  -H 'Authorization: Bearer demo-voice-tools-secret' \\
  -H 'Content-Type: application/json' \\
  -d '{"concern":"Knee pain on stairs","language":"en","maxFeeInr":"950","mode":"video","city":""}'
```

Copy the returned token into:

```bash
curl http://127.0.0.1:3001/tools/check-availability \\
  -H 'Authorization: Bearer demo-voice-tools-secret' \\
  -H 'Content-Type: application/json' \\
  -d '{"shortlistToken":"REPLACE_WITH_RETURNED_TOKEN"}'
```

The MCP tools are `match_doctors`, `check_doctor_availability` and
`book_matched_doctor` at `/mcp`, with the voice credential. The direct HTTP routes on the shared
service are `POST /v1/doctor-match` and
`POST /v1/doctor-availability`. The direct match schema accepts
`concern`, `language`, optional integer `maxFeeInr`, optional `mode`
(video/in_person), and optional `city`. The voice bridge additionally
normalizes the example's string budget, zero, any and empty city.

## Mock scope

Doctors, fees and calendars are synthetic. Ranking uses a small English
keyword map to a care area, filters stated constraints and prioritizes
orthopedics within musculoskeletal results, then lower fees. Unrecognized
concerns default to general medicine. This is a demonstration of routing,
not a clinical diagnosis or validated triage system. The urgent keyword check
is incomplete and cannot safely triage patients. Use clinician-reviewed
routing and escalation before real use. Tokens expire after ten minutes and
are bound to the service credential and running matcher instance.

Tests run with `npm test --prefix clinic`, `npm test --prefix memory` and
`node memory/integration-check.js`. No live Bolna calls were placed.

## B–C booking contract

B calls `POST /tools/book-doctor` with the voice tools bearer secret. Example:

```json
{
  "intakeId": "verified-call-id",
  "doctorId": "dr-ortho-1",
  "slotId": "dr-ortho-1-s1",
  "shortlistToken": "<exact token from match>",
  "confirmed": true
}
```

B's bridge resolves the patient ID from the known intake and adds a stable request key,
then calls C's `POST /matched-bookings`. C forwards to its clinic-owned
reservation store in the shared service. The response includes `bookingId`,
`doctorId`, `doctorName`, `slotId`, `startsAt`, `timezone`,
`status: confirmed` and `mode: mock`. Store the booking ID when confirmed.
A duplicate request returns the same booking ID. Changed data with the same
key returns 409 `idempotency_conflict`. A taken slot returns 409
`slot_unavailable`. An expired shortlist returns 400; rematch and recheck.
A patient can have one booking per intake in this prototype.

The MCP equivalent `book_matched_doctor` and shared HTTP route
`POST /v1/matched-bookings` require `patientId` and `requestKey` as well.
Use a stable request key for retries. The clinic dashboard at `/doctor`
can load matched appointments with a doctor credential through
`POST /matched-bookings/list`. Enter the synthetic patient ID for this view. The demo defaults to `demo-patient`.

The example Bolna configuration uses the system call SID as the intake
ID. The local launcher permits a fixed demo fallback through
`ALLOW_DEMO_PATIENT_FALLBACK=1`. Disable that fallback outside the demo. Before live use, bind it to a verified patient and durable intake on the
server, and verify the actual Bolna substitution in a test call. The current
confirmation flag is supplied by the agent and is suitable for the mock only.
Live booking needs a trusted confirmation workflow, authenticated identity,
provider-backed calendar mapping and reconciliation of ambiguous writes.
The mock SQLite calendar is separate from the existing Google/Cal.com
adapters. Its slots are seeded once and expire with time. Reset the demo
database only after stopping the services.
