# MediMitra clinic (C)

Synthetic demo only. For the full doctor workspace start `node start-demo.js`
from the repository root with Node 22.13+ and open http://127.0.0.1:3002/doctor.
See [doctor callbacks](../FOLLOWUPS.md) for automatic calls, the finish command
and private service configuration. The launcher preserves appointments and
call state across restarts. Its seeded calendar includes synthetic slots for
English, Kannada, Hindi, Tamil and Telugu.

The standalone clinic without memory seeds two English/Kannada appointments
30 and 90 minutes ahead. These reservations are process-local unless
`CLINIC_VISITS_FILE` is set.

    curl 'http://127.0.0.1:3002/slots?language=en'
    curl -H 'Content-Type: application/json' -d '{"intakeId":"i1","slotId":"s1","language":"en","summary":"Right knee pain since Saturday, worse on stairs.","unknowns":["Medicines"]}' http://127.0.0.1:3002/bookings

Replay returns 200. Change intakeId to i2 to see 409. GET /health checks readiness.
With memory enabled use authenticated POST /workspace/legacy and
POST /matched-bookings/list to list visits. Both booking types accept a doctor
bearer token for POST /{bookings or matched-bookings}/{id}/{action}, where
action is brief, briefing-result, debrief or debrief-result.
Set VOICE_URL in the shell to override http://127.0.0.1:3001. Use B's mock mode
for rehearsal. A failed attempt requires manual retry. Queued does not mean delivered.
Run HTTP_TEST=1 npm test for socket tests with a stub voice service.

## Standalone rehearsal

Run `npm ci` and `npm run demo` from this directory. The demo starts the clinic
on port 3002 and an isolated mock voice service on a temporary loopback port.
It books a fictional appointment through the real booking endpoint. Open
http://127.0.0.1:3002/doctor to see the corrected patient history and unknowns.
Click **Brief now** to dispatch the simulated call and watch its status update.
The terminal prints the script. Restart the demo to reset the fixture.
If port 3002 is already in use, run `DEMO_PORT=3012 npm run demo` and open
http://127.0.0.1:3012/doctor instead.

For team integration, stop the standalone demo and use `npm start`, with B
running on port 3001. Set `VOICE_URL` if B uses another loopback port.

## Google Calendar MCP mode

The clinic connects to [Google's official remote Calendar MCP server](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server).
Create two dedicated secondary test calendars for Dr A and Dr B in Google Calendar.
Create an agent-enabled Desktop OAuth client in Google Cloud, with the Calendar API
and Calendar MCP service enabled. Save its downloaded client JSON as `.calendar-oauth.json`
in this directory, then run `npm run calendar:auth` and complete the browser consent.
The resulting refresh token is stored in `.calendar-token.json` with restricted permissions.
Both files and `.env` are excluded from Git. Google event OAuth access is account-wide;
the clinic uses only the two explicitly configured test calendar IDs.

Copy `.env.example` to `.env`, set `CALENDAR_MODE=google`, and configure
`GOOGLE_CALENDAR_DR_A` and `GOOGLE_CALENDAR_DR_B` with the two dedicated calendar IDs.
For the standalone testing port, set `CLINIC_PORT=3013`. For team integration use 3002.
Run `npm run calendar:live`.

The service offers ten candidate 30-minute slots (five per doctor) in IST and filters
them against Calendar MCP `list_events`. It rechecks the selected time before
`create_event` and confirms the appointment only after Google returns its event ID.
Booking requests are serialized inside this process, and the calendar event title
contains a stable opaque booking ID to reconcile an ambiguous create response.
Events contain no patient details, have no guests or reminders, and are marked busy.
The doctor dashboard shows the Calendar confirmation and links to the actual event.

On provider failure, the relevant endpoint returns 503. A busy slot returns 409.
Calendar events persist across clinic restarts, while the integrated launcher
restores local appointment timers from its private state file. Google Calendar permits overlapping event creation, so competing writes
from outside this clinic process can still race the recheck. Use only the two dedicated
test calendars during rehearsal.

## Cal.com test mode

Create two dedicated 30-minute Cal.com event types for the test doctors.
In clinic/.env set CALENDAR_MODE=calcom, CALCOM_API_KEY, CALCOM_EVENT_DR_A,
CALCOM_EVENT_DR_B and CALCOM_TEST_EMAIL. Use a controlled test inbox because
Cal.com may send booking notifications. Keep the key out of Git and chat.
Run npm run calendar:live from clinic/. The clinic fetches available slots and
creates a confirmed booking through Cal.com API v2. The voice service continues
to use /intakes and /briefings through the existing clinic contract.
Only synthetic data is supported by this adapter. Slots are loaded at startup;
restart to refresh the seven-day window. A lost booking response requires
checking Cal.com before retrying, since automatic reconciliation is not implemented.
