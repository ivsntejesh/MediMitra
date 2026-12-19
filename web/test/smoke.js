'use strict';
// Smoke test: fixture mode contract shapes, and proxy mode (prefix stripping,
// 503 when a service is down). Run: npm test
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(env) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, MEDIMITRA_NO_DOTENV: '1', TELEGRAM_BOT_TOKEN: '', SARVAM_API_KEY: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write(d));
  p.stderr.on('data', (d) => process.env.VERBOSE && process.stderr.write(d));
  return p;
}

async function j(base, method, url, body) {
  const res = await fetch(base + url, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function waitUp(base) {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/health')).ok) return; } catch (_) { /* not yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
}

async function fixtures() {
  const base = 'http://127.0.0.1:3910';
  const p = start({ PORT: '3910', FIXTURES: 'all' });
  try {
    await waitUp(base);
    let r = await j(base, 'POST', '/voice/intakes', { intakeId: 'i1', concern: 'Knee pain', details: 'Since Saturday, worse on stairs', language: 'en', consent: true });
    assert.deepStrictEqual(r, { status: 202, data: { intakeId: 'i1', status: 'pending', mode: 'mock' } });
    r = await j(base, 'GET', '/voice/intakes/i1');
    assert.strictEqual(r.data.status, 'pending');
    assert.ok(!('summary' in r.data));
    await sleep(3200);
    r = await j(base, 'GET', '/voice/intakes/i1');
    assert.strictEqual(r.data.status, 'complete');
    assert.ok(r.data.summary && Array.isArray(r.data.unknowns));
    assert.strictEqual((await j(base, 'GET', '/voice/intakes/nope')).status, 404);
    assert.strictEqual((await j(base, 'POST', '/voice/intakes', { intakeId: 'x' })).status, 400);

    r = await j(base, 'GET', '/clinic/slots?language=en');
    assert.ok(r.data.slots.length >= 2);
    const s = r.data.slots[0];
    assert.match(s.startsAt, /\+05:30$/);
    const booking = { intakeId: 'i1', slotId: s.slotId, language: 'en', summary: 'Right knee pain', unknowns: ['Medicines'] };
    r = await j(base, 'POST', '/clinic/bookings', booking);
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.status, 'confirmed');
    const again = await j(base, 'POST', '/clinic/bookings', booking);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.data.bookingId, r.data.bookingId);
    assert.strictEqual((await j(base, 'POST', '/clinic/bookings', { ...booking, intakeId: 'i2' })).status, 409);
    r = await j(base, 'GET', '/clinic/slots?language=en');
    assert.ok(!r.data.slots.find((x) => x.slotId === s.slotId), 'booked slot should disappear');
    console.log('ok fixtures');
  } finally { p.kill(); }
}

async function proxy() {
  // Fake B on 3911 echoes method + path; C on 3912 is down.
  const seen = [];
  const fakeB = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body });
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ intakeId: 'i9', status: 'pending', mode: 'live' }));
    });
  }).listen(3911, '127.0.0.1');
  const base = 'http://127.0.0.1:3913';
  const p = start({ PORT: '3913', FIXTURES: 'none', VOICE_URL: 'http://127.0.0.1:3911', CLINIC_URL: 'http://127.0.0.1:3912' });
  try {
    await waitUp(base);
    const r = await j(base, 'POST', '/voice/intakes', { intakeId: 'i9', concern: 'x', language: 'en', consent: true });
    assert.strictEqual(r.status, 202);
    assert.strictEqual(seen[0].url, '/intakes');
    assert.strictEqual(JSON.parse(seen[0].body).intakeId, 'i9');
    const down = await j(base, 'GET', '/clinic/slots?language=en');
    assert.deepStrictEqual(down, { status: 503, data: { error: 'clinic_unavailable' } });
    console.log('ok proxy');
  } finally { p.kill(); fakeB.close(); }
}

async function aiRoutes() {
  // Fake Sarvam on 3914: answers /next-style JSON, or hangs when asked to.
  let hang = false;
  let lastReq = null;
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      lastReq = { url: req.url, key: req.headers['api-subscription-key'], body: JSON.parse(body) };
      if (hang) return; // never answer -> timeout
      const isSummary = /handoff/.test(lastReq.body.messages[0].content);
      const content = isSummary
        ? '```json\n{"summary":"Right knee pain since Saturday, worse on stairs.","unknowns":["Medicines"]}\n```'
        : '{"question":"Which knee is it?","quickReplies":["Left","Right","Both"],"done":false,"redFlag":false}';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    });
  }).listen(3914, '127.0.0.1');
  const base = 'http://127.0.0.1:3915';
  const p = start({ PORT: '3915', SARVAM_API_KEY: 'test-key', SARVAM_BASE_URL: 'http://127.0.0.1:3914', AI_TIMEOUT_MS: '500' });
  const p2 = start({ PORT: '3916', SARVAM_API_KEY: '' });
  try {
    await waitUp(base);
    assert.strictEqual((await j(base, 'GET', '/config')).data.ai, true);
    let r = await j(base, 'POST', '/ai/next', { concern: 'My knee hurts', turns: [], language: 'en' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.data, { question: 'Which knee is it?', quickReplies: ['Left', 'Right', 'Both'], done: false, redFlag: false });
    assert.strictEqual(lastReq.url, '/v2/chat/completions');
    assert.strictEqual(lastReq.key, 'test-key');
    assert.strictEqual(lastReq.body.model, 'sarvam-105b');
    assert.strictEqual(lastReq.body.reasoning_effort, 'none');
    r = await j(base, 'POST', '/ai/summary', { concern: 'My knee hurts', turns: [{ q: 'Which knee?', a: 'Right' }] });
    assert.strictEqual(r.data.summary, 'Right knee pain since Saturday, worse on stairs.');
    hang = true;
    r = await j(base, 'POST', '/ai/next', { concern: 'My knee hurts', turns: [] });
    assert.deepStrictEqual(r, { status: 503, data: { error: 'ai_unavailable' } });
    assert.strictEqual((await j(base, 'POST', '/ai/next', {})).status, 400);
    await waitUp('http://127.0.0.1:3916');
    assert.strictEqual((await j('http://127.0.0.1:3916', 'GET', '/config')).data.ai, false);
    assert.strictEqual((await j('http://127.0.0.1:3916', 'POST', '/ai/next', { concern: 'x' })).status, 503);
    console.log('ok ai');
  } finally { p.kill(); p2.kill(); fake.close(); fake.closeAllConnections(); }
}

(async () => {
  await fixtures();
  await proxy();
  await aiRoutes();
  console.log('all smoke tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
