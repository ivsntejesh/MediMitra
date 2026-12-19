# MediMitra clinic (C)

Synthetic demo only. Run Node 20+, npm install, npm test and npm start here.
Visit http://127.0.0.1:3002/doctor or /clinic/doctor through A's prefix-stripping proxy.
Restart to clear all bookings and seed two English appointments 30 and 90 minutes ahead.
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
