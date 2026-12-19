# Follow-up integration handoff

## C and shared backend

The doctor workspace supports confirmed follow-up instructions and a due time
for matched appointments. The authenticated route is
`POST /clinic/matched-bookings/:bookingId/followup` through A's proxy or
`POST /matched-bookings/:bookingId/followup` directly on clinic.
Send the doctor bearer credential and JSON with `instructions`, `dueAt`
(ISO timestamp with timezone), `language` (en, ta, te, hi, kn) and
`confirmed: true`. The server resolves the patient from the booking.
The job and doctor note are persisted. Repeating identical input returns the
existing job. The saved patient language takes precedence.

The voice worker dispatches due jobs when enabled. See FOLLOWUPS.md for
configuration, the doctor-call extraction callback and enrollment limitations.

## A — patient channels

- Link verified Telegram and web identities to the same patient ID used by
  voice. Store consent and allow patients to change their language.
- Read the `language` field from authorized patient context and offer it as
  the default. Support English, Tamil, Telugu, Hindi and Kannada.
- Show the clinician-confirmed instructions and follow-up time to the patient.
  Capture responses with the same encounter ID and stable request key.
- Test switching channels, changing language, and restarting services.

## B — Bolna

- Configure a post-consultation doctor agent with extraction fields described
  in FOLLOWUPS.md. Capture the doctor's confirmation and link the execution
  to the verified booking.
- Configure the follow-up agent, private recipient enrollment and worker.
  Pass the saved language to the speech configuration and ask about progress
  using the clinician's instructions.
- Implement authenticated completion handling to save the patient's response
  to the same encounter. Escalate concerning responses to a clinician.
- Test duplicate callbacks, unavailable calls, unknown dispatch outcomes and
  all supported languages with controlled numbers.

## Acceptance

Create a synthetic matched booking, submit a doctor-confirmed follow-up, and
check the shared history. Restart memory and verify the job remains. Verify
a voice worker claims it once when due. Confirm the patient response appears
in the same history after the completion integration is installed. Live calls
require the configured Bolna agents and verified recipient enrollment.
