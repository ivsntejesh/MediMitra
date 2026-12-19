# MediMitra

## Doctor callback

Start the four local services with `VOICE_MODE=mock node start-demo.js` using Node 22.13+.
Open [the doctor workspace](http://127.0.0.1:3002/doctor), then create a sample
visit or select a booked appointment. Each visit shows the patient summary and
the scheduled briefing and debrief times. In another terminal in the same checkout, run

```sh
node doctor-call.js
```

When multiple visits are visible, use `node doctor-call.js BOOKING_ID` with
the ID from **Visit details**. This marks the visit finished for calling purposes
and asks the **doctor** for the visit outcome. The dashboard button **Finish
visit and call me** does the same thing. Use `node doctor-call.js --brief BOOKING_ID`
to hear the patient summary first or `node doctor-call.js --status BOOKING_ID` to
check the outcome without calling.

With [live Bolna settings](FOLLOWUPS.md), start with `VOICE_MODE=live node start-demo.js`
before booking a synthetic visit. This places real calls to the configured test
numbers. Voice uses `TEST_DOCTOR_PHONE` for both doctor calls. By default the
clinic briefs the doctor 10 minutes before the start and calls for the outcome
30 minutes after the start. An early finish suppresses later reminders for that
visit. The doctor must confirm the read-back before instructions are shared.

See [Doctor discovery prototype and architecture](DOCTOR_DISCOVERY.md) for the optional Apify integration, setup and team handoff.

## Doctor matching

B can configure Bolna custom functions using [the matching handoff](voice/DOCTOR_MATCHING.md).
The voice HTTP bridge calls the shared matching service and checks only shortlisted mock calendars. The handoff also covers confirmed mock booking through C.

## Shared memory

The integrated demo also starts the shared memory MCP on port 3003. See
[memory/README.md](memory/README.md) for doctor access, Telegram setup, tests
and synthetic-data limitations. Use Node 22.13 or newer.

## Web portals

Run `node start-demo.js` from the repository root. Open the patient portal at
http://127.0.0.1:3000 and the clinic workspace at
http://127.0.0.1:3002/doctor. The patient portal also links to the clinic workspace
when the real clinic service is connected.

The clinic workspace supports appointment search, date filters, shared history
and consultation notes. In the integrated synthetic demo, choose **Create
sample visit** to populate the workspace through the mock matching and booking
flow. Use **Workspace access** to select another synthetic patient. The demo
credential is enabled automatically by the local launcher.

The portal is a synthetic prototype. Production use requires verified patient
and clinician identity, per-clinician authorization, secure deployment and
health-data controls.

## Integrated rehearsal

Install dependencies with `npm ci --prefix voice`, `npm ci --prefix clinic` and
`npm ci --prefix web`. Run `node start-demo.js` from the root. Open
http://127.0.0.1:3000 for the patient and http://127.0.0.1:3002/doctor for the doctor.
The launcher connects all three services with fixtures disabled in the web proxy.
Voice calls are simulated. Calendar mode defaults to seeded slots and can be set
to Google in `clinic/.env` using the instructions in `clinic/README.md`.
Use `WEB_PORT`, `VOICE_PORT` and `CLINIC_PORT` to select free ports.

For rehearsal, enter the knee concern, select a language, choose a simulated call,
correct the summary, select a slot and open the doctor screen. Use Brief now to
simulate the handoff. Repeat with Continue in chat and check that no call starts.

AI patient intake demo for the Bolna hackathon: chat intake, Bolna voice call, doctor booking, and a doctor brief before the visit. Synthetic data only.

| Folder   | Owner | Port | What it does |
|----------|-------|------|--------------|
| `web/`   | A     | 3000 | Patient chat UI + same-origin proxy (`/voice/*` -> 3001, `/clinic/*` -> 3002, prefix stripped) |
| `voice/` | B     | 3001 | Bolna voice intake + doctor briefing calls |
| `clinic/`| C     | 3002 | Slots, bookings, doctor view at `/doctor` |

Branches: `a-chat`, `b-voice`, `c-clinic`. A merges to `main`. Node 20+, Express, plain browser JS, in-memory state.

## Run everything (demo laptop)

Open three terminals from the repo root:

```bash
cd voice  && npm install && npm start   # 3001
cd clinic && npm install && npm start   # 3002
cd web    && npm install && FIXTURES=none npm start   # 3000
```

Then open http://localhost:3000 (patient) and http://localhost:3002/doctor (doctor).

## Run web/ alone (before integration)

```bash
cd web && npm install && npm start
```

`FIXTURES` controls what `web/` fakes locally using contract v1:

- `all` (default): fakes both B and C, nothing else needed
- `voice`: fakes B only, proxies `/clinic` to C
- `clinic`: fakes C only, proxies `/voice` to B
- `none`: proxies everything (use this for the real demo)

A yellow banner in the chat shows whenever anything is simulated.

## Secrets

Never commit `.env`, Bolna keys, phone numbers or transcripts. Each folder ships a `.env.example`.
