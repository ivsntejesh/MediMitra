'use strict';
// Places one REAL test call with each Bolna agent through voice/ in live mode:
//   1. Patient Intake  -> TEST_PATIENT_PHONE, waits for the summary
//   2. Doctor Briefing -> TEST_DOCTOR_PHONE
// Reads settings from voice/.env (VOICE_MODE=live, BOLNA_API_KEY, agent IDs,
// TEST_PATIENT_PHONE, TEST_DOCTOR_PHONE). Costs Bolna credit; answer both phones.
//   node --env-file=voice/.env voice/scripts/live-calls.js [intake|both] [language]
//   node --env-file=voice/.env voice/scripts/live-calls.js briefing ["brief text"]
const { createApp } = require('../server.js');

const which = process.argv[2] || 'both';
const language = process.argv[3] || 'hi';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const env = { ...process.env, VOICE_MODE: 'live' };
delete env.MEMORY_URL; // Shared memory isn't needed for a call test.

(async () => {
  const app = createApp({ env, memory: Promise.resolve(null) });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  try {
    if (which === 'both' || which === 'intake') {
      const intakeId = 'live-test-' + stamp;
      console.log(`\n[intake] calling patient (${language}) as ${intakeId}...`);
      const start = await send('POST', '/intakes', {
        intakeId, patientId: 'live-test', language, consent: true,
        concern: 'knee pain',
        details: 'started last Saturday after a long walk, going downstairs hurts, can still walk to work',
      });
      console.log('[intake] start:', start.status, JSON.stringify(start.data));
      if (start.status === 202) {
        const end = Date.now() + 11 * 60000;
        let last;
        while (Date.now() < end) {
          await sleep(5000);
          const r = await send('GET', '/intakes/' + intakeId);
          if (r.data.status !== last) { console.log(`[intake] ${new Date().toLocaleTimeString()} ${r.data.status}`); last = r.data.status; }
          if (r.data.status !== 'pending') { console.log('[intake] result:', JSON.stringify(r.data, null, 2)); break; }
        }
      }
    }
    if (which === 'both' || which === 'briefing') {
      const bookingId = 'live-brief-' + stamp;
      console.log(`\n[briefing] calling doctor as ${bookingId}...`);
      // Optional: a real brief as the 3rd argument (briefing mode), e.g. built from an intake call.
      const brief = (which === 'briefing' && process.argv[3]) ||
        'Your 6:00 PM IST patient prefers Kannada. Patient reports: Right knee pain since a long walk last Saturday; going downstairs hurts, walking to work is fine. Tried rest, no change. Patient corrected the side from left to right. Unknown: previous knee injuries, current medicines. Main question: how to manage stairs.';
      const r = await send('POST', '/briefings', { bookingId, intakeId: 'live-test-' + stamp, brief });
      console.log('[briefing] start:', r.status, JSON.stringify(r.data));
      console.log('[briefing] the call result shows in Bolna (Call history) once it ends.');
    }
  } finally {
    server.close();
  }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
