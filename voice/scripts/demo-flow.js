'use strict';
// End-to-end check of the integrated demo (mock calls, no Bolna, no real phones).
// Always forces VOICE_MODE=mock (it beats voice/.env), so no real calls are placed.
// Starts start-demo.js on spare ports, then walks the patient and doctor flows
// through A's proxy, B and C, and prints PASS/FAIL per step.
//   node voice/scripts/demo-flow.js
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'medimitra-flow-'));

const ports = { WEB_PORT: '3200', VOICE_PORT: '3201', CLINIC_PORT: '3202', MEMORY_PORT: '3203' };
const web = 'http://127.0.0.1:' + ports.WEB_PORT;
const voice = 'http://127.0.0.1:' + ports.VOICE_PORT;
const clinic = 'http://127.0.0.1:' + ports.CLINIC_PORT;
const DOCTOR = { Authorization: 'Bearer demo-doctor-token' };
const TOOLS = { Authorization: 'Bearer demo-voice-tools-secret' };
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function http(method, url, body, headers = {}) {
  try {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  } catch (e) { return { status: 0, data: { error: e.message } }; }
}
async function step(name, fn) {
  try { const note = await fn(); results.push(['PASS', name, note || '']); }
  catch (e) { results.push(['FAIL', name, e.message]); }
}
const expect = (ok, msg) => { if (!ok) throw new Error(msg); };
async function pollIntake(id, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await http('GET', web + '/voice/intakes/' + id);
    if (r.data.status !== 'pending' || Date.now() > end) return r;
    await sleep(500);
  }
}

(async () => {
  const env = { ...process.env, ...ports, VOICE_MODE: 'mock', CALENDAR_MODE: 'seeded', MEDIMITRA_NO_DOTENV: '1',
    TELEGRAM_BOT_TOKEN: '', CAL_API_KEY: '', MEMORY_DB: ':memory:', CLINIC_VISITS_FILE: path.join(work,'visits.json'),
    DEBRIEF_STATE_FILE: path.join(work,'debriefs.json'), BRIEFING_STATE_FILE: path.join(work,'briefings.json') };
  const demo = spawn(process.execPath, ['start-demo.js'], { cwd: path.join(__dirname, '../..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; demo.stdout.on('data', d => log += d); demo.stderr.on('data', d => log += d);
  try {
    for (let i = 0; i < 60; i++) {
      const ok = await Promise.all([web, voice, clinic].map(u => http('GET', u + '/health').then(r => r.status === 200)));
      if (ok.every(Boolean)) break;
      await sleep(500);
    }
    const health = await http('GET', voice + '/health');
    if (health.data.mode !== 'mock' || demo.exitCode !== null) throw Error('Mock stack unavailable. Check the rehearsal ports.');
    const run = Date.now().toString(36);
    const patient = 'web-test' + run;

    await step('All services healthy', async () => {
      for (const u of [web, voice, clinic]) expect((await http('GET', u + '/health')).status === 200, u + ' not healthy');
      return 'voice mode: ' + (await http('GET', voice + '/health')).data.mode;
    });

    // Patient intake by (simulated) call, then booking in chat.
    const i1 = 'i' + run + 'a';
    await step('Call intake starts through A', async () => {
      const r = await http('POST', web + '/voice/intakes', { intakeId: i1, patientId: patient, concern: 'knee pain', details: 'stairs hurt since Saturday', language: 'kn', consent: true });
      expect(r.status === 202 && r.data.status === 'pending', JSON.stringify(r.data));
      return 'mode ' + r.data.mode;
    });
    await step('Call intake completes with summary and unknowns', async () => {
      const r = await pollIntake(i1);
      expect(r.data.status === 'complete' && r.data.summary && Array.isArray(r.data.unknowns), JSON.stringify(r.data));
      return r.data.summary;
    });
    await step('Retry of same intake does not redial', async () => {
      const r = await http('POST', web + '/voice/intakes', { intakeId: i1, patientId: patient, concern: 'knee pain', language: 'kn', consent: true });
      expect(r.status === 202 && r.data.status === 'complete', JSON.stringify(r.data));
    });
    await step('Same intake ID from another patient is refused', async () => {
      const r = await http('POST', web + '/voice/intakes', { intakeId: i1, patientId: 'tg-someone', concern: 'x', language: 'en', consent: true });
      expect(r.status === 409, 'got ' + r.status);
    });

    let slot;
    await step('Kannada slots listed by C', async () => {
      const r = await http('GET', web + '/clinic/slots?language=kn');
      expect(r.status === 200 && r.data.slots?.length, JSON.stringify(r.data));
      slot = r.data.slots[0];
      return r.data.slots.length + ' slots, first ' + slot.doctor + ' ' + slot.startsAt;
    });
    for (const lang of ['hi', 'ta', 'te']) {
      await step(`Slots for ${lang}-speaking patients`, async () => {
        const r = await http('GET', web + '/clinic/slots?language=' + lang);
        expect(r.status === 200, 'status ' + r.status);
        expect(r.data.slots?.length > 0, `no ${lang} doctors: agents speak ${lang} but C only offers en/kn`);
      });
    }

    let bookingId;
    await step('Chat booking confirmed by C', async () => {
      const r = await http('POST', web + '/clinic/bookings', { intakeId: i1, patientId: patient, slotId: slot.slotId, language: 'kn', summary: 'Right knee pain since Saturday, worse on stairs.', unknowns: ['Medicines'] });
      expect((r.status === 201 || r.status === 200) && r.data.status === 'confirmed', r.status + ' ' + JSON.stringify(r.data));
      bookingId = r.data.bookingId;
      return bookingId;
    });
    await step('Doctor dashboard lists the booking', async () => {
      const page = await http('GET', clinic + '/doctor');
      expect(page.status === 200, 'dashboard ' + page.status);
      const r = await http('POST', clinic + '/workspace/legacy', {}, DOCTOR);
      expect(r.data.bookings?.some(b => b.bookingId === bookingId), 'booking missing');
    });
    await step('Brief now sends doctor briefing to B', async () => {
      const r = await http('POST', clinic + '/bookings/' + bookingId + '/brief', {}, DOCTOR);
      expect(r.status === 200 && ['simulated', 'queued'].includes(r.data.status), r.status + ' ' + JSON.stringify(r.data));
      return r.data.status;
    });
    await step('Second Brief now does not call again', async () => {
      const r = await http('POST', clinic + '/bookings/' + bookingId + '/brief', {}, DOCTOR);
      expect(r.status === 200, r.status + ' ' + JSON.stringify(r.data));
      const calls = (log.match(new RegExp('simulated briefing ' + bookingId, 'g')) || []).length;
      expect(calls === 1, 'briefing logged ' + calls + ' times');
    });

    await step('Recorded doctor callback saves a single visit outcome', async () => {
      const { doctorCall } = require('../../doctor-call');
      const outcome = await doctorCall([bookingId], ports, () => {});
      expect(outcome.status === 'complete', 'outcome ' + outcome.status);
      const again = await http('POST', clinic + '/bookings/' + bookingId + '/debrief', {}, DOCTOR);
      expect(again.data.existing, 'duplicate was not recognized');
      const history = await http('POST', clinic + '/bookings/' + bookingId + '/context', {}, DOCTOR);
      const notes = history.data.entries.filter(e => e.kind === 'doctor_note' && e.encounterId === i1 && e.text === outcome.instructions);
      expect(notes.length === 1, 'saved ' + notes.length + ' notes');
    });

    // Booking made by the agent during the call (Bolna custom functions -> B -> C).
    const i2 = 'i' + run + 'b';
    await step('In-call booking via /tools/slots and /tools/book', async () => {
      await http('POST', web + '/voice/intakes', { intakeId: i2, patientId: patient + 'b', concern: 'back pain', language: 'en', consent: true });
      const s = await http('POST', voice + '/tools/slots', { intake_id: i2, language: 'en' }, TOOLS);
      expect(s.data.ok && s.data.slots.length, JSON.stringify(s.data));
      const b = await http('POST', voice + '/tools/book', { intake_id: i2, slot_id: s.data.slots[0].slot_id, language: s.data.slots[0].language, summary: 'Lower back pain for a week.', unknowns: 'Medicines' }, TOOLS);
      expect(b.data.ok && b.data.status === 'confirmed', JSON.stringify(b.data));
      const v = await pollIntake(i2);
      expect(v.data.booking?.bookingId, 'intake view has no booking: ' + JSON.stringify(v.data));
      return b.data.doctor + ', ' + b.data.time;
    });
    await step('Tools reject calls without the secret', async () => {
      expect((await http('POST', voice + '/tools/slots', { intake_id: i2, language: 'en' })).status === 401, 'no 401');
    });
    await step('Tools refuse unknown intake IDs', async () => {
      const r = await http('POST', voice + '/tools/book', { intake_id: 'made-up', slot_id: 's1', language: 'en', summary: 'x', unknowns: '' }, TOOLS);
      expect(r.data.ok === false && r.data.error === 'unknown_intake', JSON.stringify(r.data));
    });

    // Text intake (patient declines the call).
    const i3 = 'i' + run + 'c';
    await step('Text intake without a call', async () => {
      await http('POST', web + '/voice/intakes', { intakeId: i3, patientId: patient + 'c', concern: 'headache', details: 'Since two days, worse at night', language: 'en', consent: false });
      const r = await pollIntake(i3);
      expect(r.data.status === 'complete' && r.data.mode === 'text', JSON.stringify(r.data));
      return r.data.summary;
    });

    await step('Doctor matching tools', async () => {
      const m = await http('POST', voice + '/tools/match-doctors', { concern: 'Knee pain on stairs', language: 'en', maxFeeInr: '0', mode: 'any', city: '' }, TOOLS);
      expect(m.status === 200 && m.data.status, JSON.stringify(m.data).slice(0, 200));
      return 'status ' + m.data.status;
    });
    await step('Emergency numbers', async () => {
      const r = await http('GET', web + '/voice/emergency');
      expect(r.data.contacts?.some(c => c.tel === '108') && r.data.contacts.some(c => c.tel === '112'), JSON.stringify(r.data));
    });
    await step('Scheduled callbacks status', async () => {
      const r = await http('GET', web + '/voice/scheduled-calls');
      expect(r.status === 200, 'status ' + r.status);
      return r.data.enabled ? 'on' : 'off (CAL_API_KEY / CAL_CALLBACK_EVENT_ID not set)';
    });
  } finally {
    demo.kill();
    fs.rmSync(work,{recursive:true,force:true});
  }
  const width = Math.max(...results.map(r => r[1].length));
  for (const [s, n, note] of results) console.log(`${s}  ${n.padEnd(width)}  ${note}`);
  const failed = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
