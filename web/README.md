# web/ (role A): patient chat + integration

```bash
npm install
npm start        # http://localhost:3000
npm test         # contract + proxy smoke tests
```

Env (see `.env.example`): `PORT`, `FIXTURES=all|voice|clinic|none`, `VOICE_URL`, `CLINIC_URL`.

Flow: concern -> when/impact -> language -> "Call me now" or "Continue in chat" -> summary shown for correction -> slots in IST -> booking.

- One `intakeId` per page session (`window.medimitra.intakeId` in devtools). Every proxied request logs it.
- Call path: `POST /voice/intakes` with `consent:true`, poll `GET /voice/intakes/:id` every 2 s, up to 5 min for `mode=live`, 60 s for mock. On failure or timeout: "Try again" (same ID, no redial) or "Continue in chat".
- Chat path: two more questions, then `POST /voice/intakes` with `consent:false`. B summarises only what was typed. If B is down, the patient can use their own words; nothing is invented.
- Booking: `GET /clinic/slots?language=`, `POST /clinic/bookings` with the corrected summary. Buttons lock on first tap. 409 refreshes slots. Retries reuse the same intakeId + slotId so C replays.
- Possible emergencies (chest pain, breathing trouble, etc.) stop the flow and tell the patient to call 112.
