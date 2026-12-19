# B handoff — Bolna doctor matching

Bolna calls two ordinary HTTP custom functions on B's voice service. The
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
5. Booking is a separate step. This mock does not reserve slots. B can
   connect confirmed selections to C's booking service once doctor IDs and
   calendar adapters are mapped. Recheck availability and obtain explicit
   confirmation before booking.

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

The MCP tools are `match_doctors` and `check_doctor_availability` at
`/mcp`, with the voice credential. The direct HTTP routes on the shared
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

Tests run with `npm test --prefix clinic` and
`node memory/integration-check.js`. No live Bolna calls were placed.
