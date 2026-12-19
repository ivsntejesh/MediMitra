'use strict';
// MediMitra patient chat (role A). Plain browser JS, same-origin calls only:
//   /voice/*  -> B   /clinic/*  -> C   (server.js proxies or fakes them)

const LANGS = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी Hindi' },
  { code: 'kn', label: 'ಕನ್ನಡ Kannada' },
  { code: 'ta', label: 'தமிழ் Tamil' },
  { code: 'te', label: 'తెలుగు Telugu' },
];
const LANG_NAME = Object.fromEntries(LANGS.map((l) => [l.code, l.label.split(' ').pop()]));
const POLL_MS = 2000;
const POLL_LIMIT_MS = { live: 5 * 60 * 1000, mock: 60 * 1000, text: 60 * 1000 };
const RED_FLAGS = /(chest pain|can'?t breathe|cannot breathe|difficulty breathing|unconscious|fainted|seizure|heavy bleeding|bleeding a lot|stroke|face droop|suicid|kill myself|overdose)/i;

const $ = (id) => document.getElementById(id);
const chatEl = $('chat');
const actionsEl = $('actions');
const inputEl = $('input');
const sendEl = $('send');

const state = { intakeId: newIntakeId(), patientId: webPatientId(), concern: '', details: '', language: 'en', turns: [], ai: false };
window.medimitra = state; // handy in devtools during the demo

// ---------- rendering helpers ----------
function add(cls, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + cls;
  el.textContent = text;
  chatEl.appendChild(el);
  scroll();
  return el;
}
const bot = (t) => add('bot', t);
const me = (t) => add('me', t);
const note = (t) => add('note', t);
const error = (t) => add('error', t);
function scroll() { chatEl.scrollTop = chatEl.scrollHeight; }
function setStatus(t) { $('status').textContent = t || 'Clinic assistant'; }
function typing(text) {
  const el = document.createElement('div');
  el.className = 'typing';
  el.textContent = text;
  chatEl.appendChild(el);
  scroll();
  return { set: (t) => { el.textContent = t; }, done: () => el.remove() };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait for one typed answer.
// Wait for one typed answer, or a tap on one of the optional quick replies.
function ask(placeholder, quickReplies) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      inputEl.value = '';
      inputEl.disabled = true; sendEl.disabled = true;
      $('composer').onsubmit = (ev) => ev.preventDefault();
      actionsEl.innerHTML = '';
      me(v);
      resolve(v);
    };
    actionsEl.innerHTML = '';
    for (const q of quickReplies || []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = q;
      b.onclick = () => finish(q);
      actionsEl.appendChild(b);
    }
    inputEl.disabled = false; sendEl.disabled = false;
    inputEl.placeholder = placeholder || 'Type a message';
    inputEl.focus();
    $('composer').onsubmit = (e) => {
      e.preventDefault();
      const v = inputEl.value.trim();
      if (v) finish(v);
    };
    scroll();
  });
}

// Show buttons, resolve with the chosen value. All buttons lock on first click.
function choose(options, { echo = true } = {}) {
  return new Promise((resolve) => {
    actionsEl.innerHTML = '';
    for (const opt of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (opt.primary ? ' primary' : '') + (opt.cls ? ' ' + opt.cls : '');
      if (opt.sub) {
        b.textContent = opt.label;
        const s = document.createElement('small');
        s.textContent = opt.sub;
        b.appendChild(s);
      } else {
        b.textContent = opt.label;
      }
      b.onclick = () => {
        for (const x of actionsEl.querySelectorAll('button')) x.disabled = true;
        actionsEl.innerHTML = '';
        if (echo) me(opt.echo || opt.label);
        resolve(opt.value);
      };
      actionsEl.appendChild(b);
    }
    scroll();
  });
}

async function api(method, url, body) {
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty body */ }
    return { ok: res.ok, status: res.status, data: data || {} };
  } catch (err) {
    return { ok: false, status: 0, data: { error: 'network_error' } };
  }
}

function fmtIST(iso) {
  const d = new Date(iso);
  const s = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(d);
  return s + ' IST';
}

// One synthetic patient per browser, kept across sessions so shared memory
// links this browser's visits without mixing it with other patients.
function webPatientId() {
  try {
    let id = localStorage.getItem('medimitra.patientId');
    if (!id) { id = 'web-' + newIntakeId().slice(2); localStorage.setItem('medimitra.patientId', id); }
    return id;
  } catch (_) {
    return 'web-' + newIntakeId().slice(2);
  }
}

function newIntakeId() {
  const rnd = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
  return 'i-' + rnd.replace(/-/g, '').slice(0, 10);
}

// ---------- flow ----------
async function main() {
  $('restart').onclick = () => location.reload();
  const cfg = await api('GET', '/config');
  const fx = cfg.data.fixtures || {};
  if (!fx.clinic) $('clinic-link').hidden = false;
  state.ai = Boolean(cfg.data.ai);
  const faked = [fx.voice && 'voice', fx.clinic && 'clinic'].filter(Boolean);
  if (faked.length) {
    $('banner').hidden = false;
    $('banner').textContent = `Demo fixtures on for ${faked.join(' + ')} (simulated, no real calls or bookings)`;
  }
  console.log('[medimitra] ai follow-ups', state.ai ? 'on' : 'off');
  console.log('[medimitra] intakeId', state.intakeId);

  bot("Hi, I'm MediMitra, the clinic's assistant. I can't diagnose, but I can get you to the right doctor quickly.\n\nWhat's changed with your health?");
  state.concern = await ask('e.g. My knee hurts');
  if (await redFlagStop(state.concern)) return;

  if (await followUps('first', 4, [
    { q: 'When did it start, and what is it stopping you from doing?', hint: 'e.g. Since Saturday, stairs hurt' },
  ])) return;
  state.details = answersSoFar();

  bot('Which language would you like to speak in?');
  state.language = await choose(LANGS.map((l) => ({ label: l.label, value: l.code })));

  bot('Thanks. A short call is the quickest way to get the details right. Shall I call you now, pick a time for a call, or would you rather continue here?');
  let how = await choose([
    { label: 'Call me now', value: 'call', primary: true },
    { label: 'Call me later', value: 'later' },
    { label: 'Continue in chat', value: 'chat' },
  ]);

  let result = null;
  if (how === 'later') {
    const r = await scheduleLater();
    if (r.result) result = r.result;
    else how = r.redirect;
  }
  if (how === 'call') {
    state.details = await draftDetails();
    result = await callIntake();
    if (result) {
      const next = await afterCall(result);
      if (!next) return;
      await bookSlot(next);
      return;
    }
  }
  if (!result) result = await textIntake();

  if (result.possibleEmergency && await redFlagStop('', true)) return;
  if (result.booking && result.booking.bookingId) {
    // B's agent already booked through C during the call: show it, skip our booking step.
    bot(`Here's what the doctor will see: ${result.summary}`);
    showConfirmation({ doctor: result.booking.doctor || 'Your doctor', startsAt: result.booking.startsAt, language: state.language },
      { bookingId: result.booking.bookingId }, { summary: result.summary });
    return;
  }

  const confirmed = await reviewSummary(result);
  if (confirmed.summary !== result.summary && await redFlagStop(confirmed.summary)) return; // patient edited it, so screen it
  await bookSlot(confirmed);
}

// Call an /ai route. AI drives the chat: on failure retry once quietly,
// then show "Try again" until it answers. No scripted substitute.
async function aiCall(path, body, waitText) {
  for (let attempt = 0; ; attempt++) {
    const t = typing(waitText);
    const r = await api('POST', path, body);
    t.done();
    if (r.ok) return r.data;
    if (attempt === 0) continue;
    error('I\'m having trouble thinking of the next step. Please try again.');
    await choose([{ label: 'Try again', value: 'retry', primary: true }], { echo: false });
  }
}

// Ask up to `max` follow-ups. With AI on (key set), the model picks the most
// useful next question and quick replies from everything said so far.
// Scripted questions are used only when no AI key is configured.
// Returns true if the flow was stopped for a possible emergency.
// callSummary: set after a call. It was already screened, so an AI red flag
// only counts once the patient has said something new here.
async function followUps(stage, max, scripted, callSummary) {
  let asked = 0;
  const flagged = (d) => d.redFlag && (!callSummary || asked > 0);
  for (let i = 0; i < max; i++) {
    let q = null;
    if (state.ai) {
      const d = await aiCall('/ai/next', { concern: state.concern, turns: state.turns, language: stage === 'text' ? state.language : 'en', stage, callSummary }, '…');
      if (flagged(d)) return redFlagStop('', true);
      if (d.done || !d.question) break;
      q = { q: d.question, chips: d.quickReplies || [] };
    } else {
      const s = scripted[asked];
      if (!s) break;
      q = { q: s.q, hint: s.hint, chips: [] };
    }
    bot(q.q);
    const a = await ask(q.hint, q.chips);
    state.turns.push({ q: q.q, a });
    asked++;
    if (await redFlagStop(a)) return true;
  }
  // Hit the question cap: one more AI pass so an emergency in the last answer
  // (in any language, not just the English keywords) still stops booking.
  if (state.ai && asked >= max) {
    const d = await aiCall('/ai/next', { concern: state.concern, turns: state.turns, language: stage === 'text' ? state.language : 'en', stage, callSummary }, '…');
    if (flagged(d)) return redFlagStop('', true);
  }
  return false;
}

// Full chat so far, sent to B so the call continues from the chat.
function transcript() {
  const out = [{ role: 'patient', text: state.concern }];
  for (const t of state.turns) out.push({ role: 'assistant', text: t.q }, { role: 'patient', text: t.a });
  return out.slice(-24).map((m) => ({ role: m.role, text: String(m.text).slice(0, 200) }));
}

function answersSoFar() {
  return state.turns.map((t) => t.a.trim().replace(/[.\s]+$/, '')).filter(Boolean).join('. ');
}

// Short handoff for the call (and B's text intake): AI draft, or the
// patient's own answers joined when no AI key is configured. Never invented.
async function draftDetails(callSummary) {
  const own = () => [callSummary, answersSoFar()].filter(Boolean).join(' ');
  if (!state.ai) return own();
  const d = await aiCall('/ai/summary', { concern: state.concern, turns: state.turns, callSummary }, 'Getting your details ready…');
  return d.summary || own();
}

async function redFlagStop(text, force) {
  if (!force && !RED_FLAGS.test(text)) return false;
  // B briefs the doctor with what triggered this and what the patient said so far.
  api('POST', '/voice/emergencies', {
    intakeId: state.intakeId, patientId: state.patientId, concern: state.concern || 'Not given',
    details: (state.details || answersSoFar()).slice(0, 1000),
    trigger: String(text || state.turns.at(-1)?.a || state.concern || '').slice(0, 1000),
    language: state.language,
  }).catch(() => {});
  error('This could be an emergency. Please call 108 (ambulance) or 112, or go to the nearest emergency department now. I have stopped booking so you are not delayed.');
  setStatus('Urgent: call 108 / 112');
  // Tap-to-call numbers from B's /emergency (108, 112, optional partner line).
  const r = await api('GET', '/voice/emergency');
  const lines = (r.ok && Array.isArray(r.data.contacts) ? r.data.contacts : null)
    || [{ label: 'Ambulance (108)', tel: '108' }, { label: 'Emergency (112)', tel: '112' }];
  actionsEl.innerHTML = '';
  for (const c of lines.slice(0, 4)) {
    const num = String(c.tel || '').replace(/[^+\d]/g, '');
    if (!num) continue;
    const a = document.createElement('a');
    a.className = 'chip primary';
    a.href = 'tel:' + num;
    a.textContent = 'Call ' + (c.label || num);
    actionsEl.appendChild(a);
  }
  return true;
}

// "Call me later": pick a Cal.com callback slot from B, give a number, and
// B's agent calls at that time with this chat's context.
// Returns { result } to continue to booking, or { redirect: 'call'|'chat' }.
async function scheduleLater() {
  const t = typing('Finding call times…');
  const r = await api('GET', '/voice/scheduled-calls/slots');
  t.done();
  const slots = r.ok && Array.isArray(r.data.slots) ? r.data.slots.slice(0, 6) : [];
  if (!slots.length) {
    const l = await api('GET', `/voice/scheduled-calls/link?intakeId=${encodeURIComponent(state.intakeId)}`);
    if (l.ok && /^https:\/\//.test(l.data.url || '')) {
      const card = document.createElement('div');
      card.className = 'msg bot';
      card.append('Pick a call time here: ');
      const a = document.createElement('a');
      a.href = l.data.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'open the calendar';
      card.appendChild(a);
      chatEl.appendChild(card); scroll();
    } else {
      error(r.ok ? 'There are no call times open right now.' : 'Scheduling a call isn\'t available right now.');
    }
    const v = await choose([
      { label: 'Call me now', value: 'call', primary: true },
      { label: 'Continue in chat', value: 'chat' },
    ]);
    return { redirect: v };
  }

  bot('When should we call you?');
  const start = await choose(slots.map((iso) => ({ label: fmtIST(iso), value: iso })));

  let phone = null;
  bot('What number should we call? Include the country code, for example +91 98xxxxxxxx.');
  while (!phone) {
    const raw = await ask('+91 98xxxxxxxx');
    phone = normalisePhone(raw);
    if (!phone) bot('That doesn\'t look like a phone number. Please try again, for example +91 98xxxxxxxx.');
  }

  // Leave the chat so far with B so the scheduled call starts from it.
  state.details = await draftDetails();
  const intake = await api('POST', '/voice/intakes', { intakeId: state.intakeId, concern: state.concern, details: state.details, language: state.language, consent: false, channel: 'web', patientId: state.patientId, transcript: transcript() });

  if (!intake.ok) {
    error('Your chat could not be saved. Please continue in chat and try again.');
    return { redirect: 'chat' };
  }

  for (;;) {
    setStatus('Scheduling your call…');
    const b = await api('POST', '/voice/scheduled-calls', { intakeId: state.intakeId, start, phone });
    setStatus();
    if (b.ok) {
      note(`Call booked for ${fmtIST(b.data.startsAt || start)} to ${b.data.phone || maskPhone(phone)}. Our assistant will call with what you've told me here.`);
      break;
    }
    error(`I couldn't book that call time (${b.data.error || b.status || 'network'}).`);
    const v = await choose([
      { label: 'Try again', value: 'retry', primary: true },
      { label: 'Continue in chat', value: 'chat' },
    ]);
    if (v === 'chat') return { redirect: 'chat' };
  }

  bot('While you wait for the call, let\'s book you a doctor.');
  if (intake.ok) {
    const done = await pollIntake('text', 'Writing up your answers…');
    if (done.result) return { result: done.result };
  }
  return { result: { summary: state.details || `${state.concern}.`, unknowns: [] } };
}

function normalisePhone(raw) {
  const s = String(raw || '').trim();
  const digits = s.replace(/\D/g, '');
  let out = null;
  if (s.startsWith('+')) out = '+' + digits;
  else if (digits.length === 10) out = '+91' + digits;
  else if (digits.length === 12 && digits.startsWith('91')) out = '+' + digits;
  return out && /^\+[1-9]\d{7,14}$/.test(out) ? out : null;
}

function maskPhone(p) { return p.slice(0, 3) + '****' + p.slice(-3); }

// Voice intake via B. Returns {summary, unknowns} or null to fall back to text.
async function callIntake() {
  const body = { intakeId: state.intakeId, concern: state.concern, details: state.details, language: state.language, consent: true, channel: 'web', patientId: state.patientId, transcript: transcript() };
  for (;;) {
    setStatus('Starting your call…');
    const start = await api('POST', '/voice/intakes', body);
    let outcome;
    if (!start.ok) {
      outcome = { failed: true, why: start.status === 503 || start.status === 0 ? 'The calling service is not reachable right now.' : `The call could not start (${start.data.error || start.status}).` };
    } else {
      const mode = start.data.mode || 'mock';
      note(mode === 'live' ? 'Calling your registered number now. Please pick up.' : 'Starting a simulated call (demo mode).');
      outcome = await pollIntake(mode, 'On the call… I\'ll show you the summary when it ends.');
    }
    setStatus();
    if (outcome.result) return outcome.result;

    error(outcome.why);
    const next = await choose([
      { label: 'Try again', value: 'retry', primary: true },
      { label: 'Continue in chat', value: 'chat' },
    ]);
    if (next === 'chat') return null;
  }
}

// Poll GET /voice/intakes/:id every 2s until complete/failed/timeout.
async function pollIntake(mode, waitingText) {
  const limit = POLL_LIMIT_MS[mode] || POLL_LIMIT_MS.mock;
  const deadline = Date.now() + limit;
  const t = typing(waitingText);
  try {
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const r = await api('GET', `/voice/intakes/${encodeURIComponent(state.intakeId)}`);
      if (r.ok && r.data.status === 'complete') {
        return { result: { summary: r.data.summary || '', unknowns: r.data.unknowns || [], mode: r.data.mode || mode,
          booking: r.data.booking || null, possibleEmergency: Boolean(r.data.possibleEmergency) } };
      }
      if (r.ok && r.data.status === 'failed') {
        return { failed: true, why: `The call didn't complete${r.data.error ? ` (${r.data.error})` : ''}.` };
      }
      if (!r.ok && r.status !== 0 && r.status !== 503) {
        return { failed: true, why: `Couldn't check the call (${r.data.error || r.status}).` };
      }
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (r.ok && r.data.callEnded) t.set('Call ended. Preparing your summary…');
      else if (mode === 'live') t.set(`${waitingText} (${Math.max(0, left)}s)`);
    }
    return { failed: true, why: 'The call is taking longer than expected.' };
  } finally {
    t.done();
  }
}

// Text intake via B with consent=false. B only summarises what was typed.
// After a call: show the call summary and next steps.
// Returns {summary, unknowns} to book, or null when finished.
async function afterCall(result) {
  let r = result;
  let recalls = 0;
  for (;;) {
    if (r.possibleEmergency) { await redFlagStop('', true); return null; }
    if (r.booking && r.booking.bookingId) {
      bot(`Call summary: ${r.summary}`);
      showConfirmation({ doctor: r.booking.doctor || 'Your doctor', startsAt: r.booking.startsAt, language: state.language },
        { bookingId: r.booking.bookingId }, { summary: r.summary });
      return null;
    }
    const card = document.createElement('div');
    card.className = 'card';
    const h = document.createElement('h3'); h.textContent = 'Call summary';
    const p = document.createElement('div'); p.textContent = r.summary;
    card.append(h, p);
    if ((r.unknowns || []).length) {
      const u = document.createElement('div'); u.className = 'k'; u.textContent = 'Still unknown: ' + r.unknowns.join(', ');
      card.appendChild(u);
    }
    chatEl.appendChild(card); scroll();
    bot('What would you like to do next?');
    const v = await choose([
      { label: 'Book an appointment', value: 'book', primary: true },
      { label: 'Fix the summary', value: 'fix' },
      { label: 'Add more details', value: 'more' },
      { label: 'Call me again', value: 'again' },
      { label: 'I need emergency help', value: 'emergency' },
      { label: 'That\'s all for now', value: 'done' },
    ]);
    if (v === 'book') return { summary: r.summary, unknowns: r.unknowns || [] };
    if (v === 'emergency') { await redFlagStop('', true); return null; }
    if (v === 'done') { bot('Thanks. Your summary is saved for the clinic. Tap "New" whenever you want to book.'); return null; }
    if (v === 'fix') {
      bot('Send the corrected summary in one message (for example change left to right).');
      const fixed = await ask('Corrected summary');
      if (await redFlagStop(fixed)) return null;
      if (fixed.trim()) r = { ...r, summary: fixed.trim() };
    } else if (v === 'more') {
      const before = state.turns.length;
      if (await followUps('text', 2, [{ q: 'What else should the doctor know?', hint: '' }], r.summary)) return null;
      if (state.turns.length > before) r = { ...r, summary: await draftDetails(r.summary) };
    } else if (v === 'again') {
      state.intakeId = state.intakeId.replace(/-r\d+$/, '') + '-r' + (++recalls);
      state.details = r.summary;
      const again = await callIntake();
      if (again) r = again;
    }
  }
}

async function textIntake() {
  bot('No problem, let\'s continue here.');
  if (await followUps('text', 3, [
    { q: 'Where exactly is it (which side or spot), and is it getting better or worse?', hint: 'e.g. Right knee, getting worse' },
    { q: 'Are you taking any medicines, or have you had problems there before? Say "none" if not.', hint: 'e.g. None' },
  ])) throw new Error('stopped');

  const details = await draftDetails();
  state.details = details;
  const body = { intakeId: state.intakeId, concern: state.concern, details, language: state.language, consent: false, channel: 'web', patientId: state.patientId, transcript: transcript() };

  for (;;) {
    const start = await api('POST', '/voice/intakes', body);
    let outcome;
    if (start.ok) outcome = await pollIntake('text', 'Writing up your answers…');
    else outcome = { failed: true, why: 'I couldn\'t reach the intake service.' };
    if (outcome.result) return outcome.result;

    error(outcome.why);
    const next = await choose([
      { label: 'Try again', value: 'retry', primary: true },
      { label: 'Use my own words', value: 'own' },
    ]);
    if (next === 'own') {
      // Built only from what the patient typed; the patient reviews it next.
      return { summary: `${state.concern}. ${details}.`.replace(/\.\./g, '.'), unknowns: [], mode: 'text' };
    }
  }
}

// Show the summary for correction before booking.
function reviewSummary(result) {
  bot('Here\'s what I\'ll share with the doctor. Please fix anything that\'s wrong (for example left vs right).');
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = '<h3>Your summary</h3>'
    + '<label for="sumText">What you told us</label><textarea id="sumText" rows="3"></textarea>'
    + '<label for="unkText">Still unknown (comma separated)</label><input id="unkText" type="text">';
  chatEl.appendChild(card);
  card.querySelector('#sumText').value = result.summary;
  card.querySelector('#unkText').value = (result.unknowns || []).join(', ');
  scroll();

  return (async () => {
    for (;;) {
      await choose([{ label: 'Looks right, find a doctor', value: 'ok', primary: true }], { echo: false });
      const summary = card.querySelector('#sumText').value.trim();
      const unknowns = card.querySelector('#unkText').value.split(',').map((s) => s.trim()).filter(Boolean);
      if (!summary) { error('The summary can\'t be empty.'); continue; }
      card.querySelectorAll('textarea,input').forEach((el) => { el.disabled = true; });
      me('Confirmed: ' + summary);
      return { summary, unknowns };
    }
  })();
}

async function bookSlot(confirmed) {
  let anyLanguage = false;
  for (;;) {
    setStatus('Finding a doctor…');
    const q = anyLanguage ? '' : `?language=${encodeURIComponent(state.language)}`;
    const r = await api('GET', `/clinic/slots${q}`);
    setStatus();
    if (!r.ok) {
      error('I couldn\'t load appointment times.');
      await choose([{ label: 'Try again', value: 'retry', primary: true }]);
      continue;
    }
    const slots = r.data.slots || [];
    if (!slots.length) {
      bot(anyLanguage ? 'There are no open times right now.' : `No open times with a ${LANG_NAME[state.language] || state.language}-speaking doctor right now.`);
      const next = await choose([
        { label: 'Refresh', value: 'refresh', primary: true },
        ...(anyLanguage ? [] : [{ label: 'Show any language', value: 'any' }]),
      ]);
      if (next === 'any') anyLanguage = true;
      continue;
    }

    bot('These doctors are available. Pick a time:');
    const slot = await choose(slots.map((s) => ({
      label: `${s.doctor} · ${fmtIST(s.startsAt)}`,
      sub: `Speaks ${LANG_NAME[s.language] || s.language}`,
      echo: `${s.doctor}, ${fmtIST(s.startsAt)}`,
      value: s,
      cls: 'slot',
    })));

    const done = await confirmBooking(slot, confirmed);
    if (done === 'taken') {
      note('Sorry, someone just took that time. Here are the latest times.');
      continue;
    }
    return;
  }
}

async function confirmBooking(slot, confirmed) {
  const body = {
    intakeId: state.intakeId, slotId: slot.slotId, language: slot.language || state.language,
    patientId: state.patientId,
    summary: confirmed.summary, unknowns: confirmed.unknowns,
  };
  for (;;) {
    setStatus('Booking…');
    const r = await api('POST', '/clinic/bookings', body);
    setStatus();
    if (r.status === 409) return 'taken';
    if (r.ok && r.data.status === 'confirmed') {
      showConfirmation(slot, r.data, confirmed);
      return 'ok';
    }
    error(`The booking didn't go through (${r.data.error || r.status || 'network'}).`);
    // Retrying with the same intakeId + slotId is safe: C replays the same booking.
    const next = await choose([
      { label: 'Try again', value: 'retry', primary: true },
      { label: 'Pick another time', value: 'other' },
    ]);
    if (next === 'other') return 'taken';
  }
}

function showConfirmation(slot, booking, confirmed) {
  const card = document.createElement('div');
  card.className = 'card';
  const rows = [
    ['Doctor', slot.doctor],
    ['When', slot.startsAt ? fmtIST(slot.startsAt) : 'To be confirmed'],
    ['Language', LANG_NAME[slot.language] || slot.language],
    ['Booking', booking.bookingId],
  ];
  card.innerHTML = '<h3>Appointment confirmed</h3>';
  for (const [k, v] of rows) {
    const row = document.createElement('div');
    row.className = 'row';
    const kk = document.createElement('span'); kk.className = 'k'; kk.textContent = k;
    const vv = document.createElement('span'); vv.className = 'v'; vv.textContent = v;
    row.append(kk, vv);
    card.appendChild(row);
  }
  chatEl.appendChild(card);
  bot(`You're booked. ${slot.doctor} will get your summary before the visit, so you won't need to repeat yourself.`);
  setStatus('Booked');
  scroll();
  console.log('[medimitra] booked', { intakeId: state.intakeId, ...booking, summary: confirmed.summary });
}

main().catch((err) => {
  if (err && err.message === 'stopped') return;
  console.error(err);
  error('Something went wrong. Tap "New" to start again.');
});
