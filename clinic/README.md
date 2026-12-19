# MediMitra clinic (C)

Synthetic demo only. Run Node 20+, npm install, npm test and npm start here.
Visit http://127.0.0.1:3002/doctor or /clinic/doctor through A's prefix-stripping proxy.
Restart to clear all bookings and seed two appointments 30 and 90 minutes ahead,
each available in English or Kannada. A booking reserves the slot in both languages.
Replace calendar() with a slot snapshot via clinic({slots}) for a test calendar.
Reservations are process-local. Do not expose the dashboard or use real patient data.

    curl 'http://127.0.0.1:3002/slots?language=en'
    curl -H 'Content-Type: application/json' -d '{"intakeId":"i1","slotId":"s1","language":"en","summary":"Right knee pain since Saturday, worse on stairs.","unknowns":["Medicines"]}' http://127.0.0.1:3002/bookings

Replay returns 200. Change intakeId to i2 to see 409. GET /health checks readiness.
The dashboard polls GET /bookings. Brief now and the ten-minute timer use the same
guard. B must deduplicate POST /briefings by bookingId across uncertain failures.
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
