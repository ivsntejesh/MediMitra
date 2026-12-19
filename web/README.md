# web/ (role A): patient chat + integration

```bash
npm install
npm start        # http://localhost:3000
npm test         # contract + proxy smoke tests
```

Env (see `.env.example`): `PORT`, `FIXTURES=all|voice|clinic|none`, `VOICE_URL`, `CLINIC_URL`, `SARVAM_API_KEY`, `SARVAM_MODEL` (default `sarvam-105b`), `SARVAM_REASONING` (default `none`), `AI_TIMEOUT_MS` (default 8000).

## Smart follow-ups (optional)

Copy `.env.example` to `.env` and set `SARVAM_API_KEY`. The server then calls Sarvam token factory (`POST https://api.sarvam.ai/v2/chat/completions`, model `sarvam-105b` by default for Indian languages, reasoning off; `gemma4` = Gemma 4 31B also works) to:

- pick the next most useful question from what the patient has said, with tap-able quick replies (up to 4 before the call, up to 3 more in chat, in the patient's language once chosen)
- draft the short handoff line sent to B as `details`
- flag possible emergencies (on top of the keyword check)

The key never reaches the browser. With a key set, AI drives the chat: if Sarvam errors or takes longer than `AI_TIMEOUT_MS`, the browser retries once, then shows "Try again". There is no scripted substitute. Scripted questions are used only when no key is configured. No diagnosis or treatment advice; contract v1 unchanged.

Flow: concern -> when/impact -> language -> "Call me now" or "Continue in chat" -> summary shown for correction -> slots in IST -> booking.

- One `intakeId` per page session (`window.medimitra.intakeId` in devtools). Every proxied request logs it.
- Call path: `POST /voice/intakes` with `consent:true`, poll `GET /voice/intakes/:id` every 2 s, up to 5 min for `mode=live`, 60 s for mock. On failure or timeout: "Try again" (same ID, no redial) or "Continue in chat".
- Chat path: two more questions, then `POST /voice/intakes` with `consent:false`. B summarises only what was typed. If B is down, the patient can use their own words; nothing is invented.
- Booking: `GET /clinic/slots?language=`, `POST /clinic/bookings` with the corrected summary. Buttons lock on first tap. 409 refreshes slots. Retries reuse the same intakeId + slotId so C replays.
- Possible emergencies (chest pain, breathing trouble, etc.) stop the flow and tell the patient to call 112.

## Telegram bot (patient channel)

Set `TELEGRAM_BOT_TOKEN` in `web/.env` (create a bot with @BotFather) and start the server as usual. The bot uses long polling, so it needs no public URL or webhook. It starts with the server and logs `[telegram] bot @name polling`.

The bot runs the same intake as the web chat by calling this server's own `/ai`, `/voice` and `/clinic` routes, so fixtures, proxying and logs are shared. Private chats only. `/start` begins a new request with a fresh `intakeId` (`tg-...`). Buttons lock after one tap.

Note: `memory/` also has a Telegram webhook adapter. Don't register a webhook for the same bot while this one is polling; the bot clears any webhook on startup.

## Call continues from the chat

`POST /voice/intakes` now also carries two optional, additive fields (contract v1 otherwise unchanged):

- `channel`: `"web"` or `"telegram"`
- `transcript`: the chat so far, `[{ "role": "patient" | "assistant", "text": "..." }]`, last 24 turns, 200 chars each

`details` is the AI-drafted handoff line. B should put `transcript` and `details` into the Bolna agent's `user_data` so the call opens from what the patient already said.

## Patient IDs for shared memory

Intakes and bookings also carry an optional `patientId`: `web-<random>` kept in the browser's localStorage, or `tg-<hash of chat id>` for Telegram (stable per chat, raw chat id not shared). Today `voice/` and `clinic/` still use the single `MEMORY_PATIENT_ID=demo-patient` from `start-demo.js`, so memory is shared by everyone until they read `patientId` from the request and the memory demo credentials allow those IDs.

## Call me later (Cal.com via voice/)

The call choice now offers **Call me later** in the web chat and the bot. It uses PR 4's voice routes through the proxy: `GET /voice/scheduled-calls/slots` (up to 6 shown in IST), then asks for the patient's number (Telegram: "Share my number" button or typed; web: typed, `+91` assumed for 10 digits), leaves the chat so far with B (`POST /voice/intakes`, `consent:false`, same `intakeId`) and books with `POST /voice/scheduled-calls {intakeId, start, phone}`. The number is never logged or added to the transcript. If scheduling is off (`cal_disabled`) it offers the Cal.com link if set, otherwise "Call me now" or "Continue in chat". After booking the call, the patient continues to the summary and doctor booking.

Emergency stops now show tap-to-call numbers from `GET /voice/emergency` (108, 112, optional partner), falling back to 108/112.

## After a call: summary and next steps

When a call finishes ("Call me now"), the chat and the bot show the call summary and offer: Book an appointment, Fix the summary, Add more details, Call me again (new intakeId suffix `-rN`), I need emergency help, That's all for now. A `possibleEmergency` result goes straight to the emergency numbers; a `booking` made during the call is shown and A's booking step is skipped. The doctor list for "Book an appointment" is C's `/slots` today and can be swapped for a richer doctor picker later.

For "Call me later", the bot watches `GET /voice/scheduled-calls` from the slot start for 45 minutes. When the call's entry has `state: "completed"` with `summary` (plus optional `unknowns`, `possibleEmergency`, `booking`), it sends the same summary and next steps in Telegram. `voice/` needs to set those fields when the scheduled Bolna execution completes.

### Telegram: voice notes, photos and PDFs

- Voice notes (up to 1 minute) are transcribed with Sarvam speech-to-text (`saaras:v4`, same `SARVAM_API_KEY`), echoed back as "I heard: …", and used as the patient's typed answer.
- Photos and PDFs (up to 10 MB) are stored per patient under `web/uploads/<patientId>/` (git-ignored, local only). A short note goes on the shared memory record so the doctor's context shows the file was shared.
- The patient-confirmed (or corrected) summary is also written to shared memory under the patient's `tg-…` ID.
- Memory writes need `MEMORY_URL` and `MEMORY_TOKEN` (start-demo.js sets `demo-telegram-token`). Without them the bot still works and skips the notes.
- Emergency screen: the doctor brief is sent after 60 s (`EMERGENCY_BRIEF_DELAY_MS`) unless the patient taps "Not an emergency, continue". "Start over" sends it at once.
- Doctor matching: before the slot list the bot shows C's top 3 matched doctors (via B's `/voice/tools/match-doctors`, needs `VOICE_TOOLS_SECRET`; start-demo sets it). Suggestion only.
- `/record` shows the patient the same shared record the doctor sees (call summaries, confirmed summary, files, doctor notes).
- Doctor notes and follow-ups written in the clinic workspace are pushed to the patient's chat (checked every 20 s, `DOCTOR_NOTE_POLL_MS`).
