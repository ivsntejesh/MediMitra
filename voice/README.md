# Voice service

Run `npm install` and `npm start` on Node 20.19 or newer. The service runs on
127.0.0.1:3001 and implements the sprint contract in mock mode. Calls are simulated.
Text intake replaces pending mock intake for the same ID. Briefings deduplicate by booking ID.
Live Bolna calls require a provider adapter and authorized test destinations.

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
- `GET /scheduled-calls` → armed / simulated / queued / failed / cancelled calls (phone masked)
- `POST /scheduled-calls/poll` → poll Cal.com now (for demos)

At the slot start the booking is re-read; cancelled or moved bookings are not
dialled. `VOICE_MODE=mock` logs instead of calling Bolna. `CALL_ONLY_TO` limits
which numbers can be dialled.

## Emergency

`GET /emergency` returns 108, 112 and an optional partner line (`EMERGENCY_PARTNER_*`)
with `tel:` links; `GET /emergency/page` is a tap-to-call page. Nothing books an
ambulance: no public India ambulance API exists that we can call.
