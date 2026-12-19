# MediMitra architecture and acceptance tests

Reviewed application revision 469086e. The diagrams describe service calls. The web frontend and Telegram bot share an intake workflow. They can still generate different patient IDs for the same person.

```mermaid
flowchart TD
  P[Patient browser] --> A[A web service 3000]
  T[Telegram bot long polling] --> A
  A -->|/voice/intakes| B[B voice 3001]
  B -->|live mode only| V[Bolna intake agent]
  A -->|/clinic/slots and /clinic/bookings| C[C clinic 3002]
  V -->|authenticated HTTPS custom functions via B| C
  C -->|legacy slot provider| G[Seeded slots or configured Google Calendar or Cal.com]
  C -->|doctor briefing| B
  D[Doctor workspace] --> C
  C -->|context and doctor notes| M[Shared HTTP and MCP service 3003]
  B -->|patient report and context| M
  M --> S[(SQLite patient history)]
  A -->|schedule later via B| K[Cal.com callback event]
  K -->|B polls and dials at scheduled time| V
```

A callback reserves time for the voice assistant to call the patient. A doctor appointment reserves time on a clinician calendar. Track and confirm these separately.

```mermaid
flowchart LR
  V[Bolna] -->|HTTPS tool| B[Voice bridge]
  B -->|match and availability| M[Shared service]
  M -->|rank by concern and preferences| R[Fixed synthetic doctor roster]
  R --> Q[Signed shortlist of up to three]
  Q --> S[SQLite simulated slots]
  B -->|confirmed matched booking| C[Clinic]
  C --> M
  M --> S
  B -->|discover doctors| X[Shared discovery tool]
  X -->|city and specialty only| AP[Apify Practo Actor]
  AP --> F[Apply budget and return up to three listings]
```

There is no implemented connection from an external profile to a participating clinician calendar. A name match is insufficient. Connecting the legacy calendar adapter alone does not enable real bookings from the matched shortlist.

## Team handoff

| Owner | Next repository change | Acceptance criterion |
|---|---|---|
| A | Add discovery to the patient web and Telegram flows through an authenticated server-side route. Collect city, specialty and optional fee limit. | Both channels show sourced profiles, unknown fees, empty results and upstream failures. Only verified bookable options offer a reservation. |
| B | Configure the discovery HTTPS function in the test Bolna agent. Add prefetch or asynchronous lookup for slow provider responses. Persist call-to-intake mapping. | A controlled call can read results, survive a provider timeout and resume the correct encounter after a service restart. |
| C | Map stable directory and clinic IDs to authorized calendars. Connect shortlisted availability and confirmed reservations to that mapping. | Only selected doctors' calendars are queried. Two simultaneous claims produce one confirmed event. |
| Shared | Enroll and link patient identities across channels, scope clinician access, and persist callback and retry state. | One enrolled patient can resume across channels and another patient's report is inaccessible. |

## Testing plan

Use synthetic patients and isolated test calendars. Start with Node 22.13+ and install dependencies using npm ci in web, voice and clinic. Run the automated tests from the repository root.

```sh
npm test --prefix web && npm test --prefix voice && npm test --prefix clinic && npm test --prefix memory && node memory/integration-check.js
```

| Stage | Exercise | Pass condition and evidence |
|---|---|---|
| 1. Components | Run the command above. | Web smoke, voice, clinic, memory and four-service integration all pass. Record revision and test output. |
| 2. Service rehearsal | Integration script submits an intake, records a completion, matches doctors, reserves a slot twice, appends a note and requests patient context. | Same booking ID on replay, doctor's note visible to authorized voice context, second patient's history isolated. Automated. |
| 3. Patient and doctor screens | Start node start-demo.js with VOICE_MODE=mock and CALENDAR_MODE=seeded. Open patient port 3000 and doctor port 3002/doctor. Enter a synthetic concern, correct summary, choose a slot, save a doctor note. Repeat with Continue in chat. | One appointment, corrected summary and saved note visible after refresh. Chat-only path places zero calls. Record booking ID. |
| 4. Telegram | Use a controlled private bot chat. Exercise text intake, call now, call later, cancellation and emergency action. | Callback and doctor booking have separate confirmations. An in-call booking is never repeated by the bot. Emergency flow interrupts routine booking. |
| 5. Discovery | Enable the memory service using DOCTOR_DISCOVERY.md. Try Bangalore, Orthopedist and a fee cap. Repeat with a tighter cap, unsupported city, missing credentials and provider timeout. | At most three sourced results meeting known budget. Empty results, invalid requests and upstream errors remain distinguishable. Record latency and actual charge. |
| 6. Live voice and calendar | Use a controlled phone, test agent, HTTPS bridge and dedicated clinician calendar. Confirm one appointment, retry and then request a competing slot. | Provider confirms exactly one event. Call summary reaches the correct encounter. Test separately for legacy and matched booking once the latter has a live adapter. |
| 7. Recovery and access | Restart between intake and callback, replay completion, change patient ID, try unauthorized clinician, expire shortlist, disconnect calendar mid-booking. | No cross-patient disclosure, duplicate events or false confirmations. Reconcile uncertain provider writes before retry. Record outstanding failures before pilot use. |

Stages 1 and 2 passed locally at the reviewed revision. Stages 3–7 include manual experiences, external credentials and target behaviors for outstanding work. Run them separately and record actual outcomes.
