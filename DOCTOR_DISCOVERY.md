# Doctor discovery prototype and architecture

## What is implemented

The shared MCP at `memory/server.js /mcp` exposes `discover_doctors` to
voice and intake credentials. The same operation is available at
`POST /v1/doctor-discovery`. B's optional
`POST /tools/discover-doctors` bridges a Bolna HTTPS custom function to it,
using the existing voice tools bearer secret. This is a separate read-only
path; the existing matching and booking contracts remain synthetic.

The adapter calls the community [Apify Practo Actor](https://apify.com/logiover/practo-scraper)
through [Apify's synchronous run API](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post).
It accepts an allowlisted city, specialty and optional maximum fee. It sends
only city and specialty to Apify, requests at most 20 results, caps the run
at $0.10 using Apify's maximum-charge option, and returns up to three unique
profile links. Unknown fees are excluded when a budget is specified. Results
are marked unverified, availability not checked and not bookable. A five-minute
in-process cache and single concurrent run reduce repeat charges. Limits are
per run, not an account-wide spending cap. Provider failures return an error.

## Enable a controlled live experiment

Use Node 22.13+. Set `DOCTOR_DISCOVERY_ENABLED=1` and `APIFY_TOKEN` in the
**memory service's private environment**, never in Git or a browser. Set an
account-level spending limit in Apify before testing. Restart memory. The
default is disabled. No live provider run was performed during implementation.

With memory running and an authorized voice/intake bearer credential:

```bash
curl -X POST http://127.0.0.1:3003/v1/doctor-discovery \
  -H "Authorization: Bearer $MEMORY_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"city":"Bangalore","specialty":"Orthopedist","maxFeeInr":900}'
```

Or call the MCP tool with the same arguments. B can configure a custom HTTPS
function pointing to `/tools/discover-doctors` with the voice secret in the
Authorization header. The request body uses the same fields. No Bolna agent
configuration is changed automatically. The endpoint may take up to 100 seconds,
which can exceed a voice tool's timeout. Prefer background prefetch or a
job/poll interface before integrating into a live call. Do not retry blindly
after a timeout because the paid run may still be running.

Tests use a fake provider response. Validate actual Actor field names, city
coverage, fees, source links, cost and latency with a limited authorized live
run before relying on results. Review Practo/Actor access terms and data
licensing before enabling third-party collection.

## Current architecture

- A: `web/` patient chat and Telegram bot, proxying voice and clinic APIs.
- B: `voice/` Bolna HTTP bridge, intake, callback scheduling, matching and
  booking custom functions. Bolna calls HTTPS functions; the shared MCP is
  not a native Bolna tool connection.
- C: `clinic/` doctor dashboard, matching rules, synthetic booking store and
  separate Google Calendar/Cal.com adapters.
- Shared: `memory/` role-scoped HTTP/MCP memory, SQLite history and synthetic
  matched booking store. The current matcher uses a fixed doctor roster.
- New: optional discovery tool -> Apify -> public listing candidates. It does
  not change the synthetic roster or book a real doctor.

## Gaps and ownership

**A — patient experience**

1. Add a clearly labelled external discovery view with source links, fee
   freshness and unknown fields. Ask for city, specialty and budget; allow
   changes. Keep the synthetic booking flow visibly separate.
2. Add loading, timeout, no-result and provider-error states. Do not present
   external listings as confirmed appointments. Link to the source for contact
   until a participating clinic is verified.
3. Confirm language, mode and locality with the patient. The prototype does
   not establish these from listing data.

**B — voice**

1. Configure and test the optional HTTPS function with a secret and verify
   Bolna's real payload and timeout limits. Avoid blocking a call on a scraper.
2. Collect explicit specialty and preferences; present unverified names and
   fees accurately. Never pass transcripts or patient identifiers to Apify.
3. Implement clinician-reviewed routing and urgent escalation. Existing
   keyword routing is incomplete and cannot rule out emergencies.
4. Bind calls to verified patients and durable encounters. Require trusted
   confirmation before booking; agent-supplied confirmation is demo-only.

**C / shared backend — booking and governance**

1. Establish participating doctor agreements, verified credentials, stable
   provider IDs and a mapping to authorized calendars. A public listing is
   not a calendar authorization. Practo's partner API is a potential route
   subject to approval.
2. Reconcile external candidates to participating doctors only. Add live
   availability, conflict-safe booking, cancellation, durable idempotency and
   reconciliation after uncertain writes. Existing matched slots are mock;
   Google/Cal.com adapters are separate and do not automatically power them.
3. Validate fee, language, modality and availability against authoritative
   sources. Define explicit handling of missing or stale fields and ranking
   criteria beyond the prototype's source order.
4. Implement patient consent, individual clinician authorization, encrypted
   storage, audit, retention/deletion and secure deployment. Replace
   process-local intake mappings and cache for multi-instance operation.
5. Add rate limits, global spend quotas, observability and provider contracts.
   Run live end-to-end tests only with authorized test accounts and consent.

## Verification

```bash
npm test --prefix clinic
npm test --prefix memory
npm test --prefix voice
npm test --prefix web
node memory/integration-check.js
```
