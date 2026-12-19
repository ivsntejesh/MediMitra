'use strict';
// Local stand-in for B (voice/) following contract v1. Mock calls complete
// after 3 seconds with the shared sample; text intakes complete at once and
// only summarise what the patient supplied. Never invents answers.
const express = require('express');

module.exports = function voiceFixture() {
  const r = express.Router();
  r.use(express.json());
  const intakes = new Map();

  r.get('/health', (req, res) => res.json({ ok: true }));

  r.post('/intakes', (req, res) => {
    const { intakeId, concern, details, language, consent } = req.body || {};
    req.intakeId = intakeId;
    if (!intakeId || !concern || !language || typeof consent !== 'boolean') {
      return res.status(400).json({ error: 'invalid_input' });
    }
    const existing = intakes.get(intakeId);
    if (consent && existing) {
      // Retry of the same ID: no redial.
      return res.status(202).json(publicView(existing));
    }
    if (!consent) {
      const rec = {
        intakeId, mode: 'text', status: 'complete',
        summary: textSummary(concern, details),
        unknowns: guessUnknowns(details),
      };
      intakes.set(intakeId, rec);
      return res.status(202).json({ intakeId, status: 'pending', mode: 'text' });
    }
    const rec = { intakeId, mode: 'mock', status: 'pending' };
    intakes.set(intakeId, rec);
    setTimeout(() => {
      if (rec.mode !== 'mock') return; // completed by text meanwhile
      rec.status = 'complete';
      rec.summary = 'Right knee pain since Saturday, worse on stairs.';
      rec.unknowns = ['Medicines'];
    }, 3000);
    res.status(202).json({ intakeId, status: 'pending', mode: 'mock' });
  });

  // Doctor questions from the briefing call. The fixture clinic never briefs,
  // so the first poll for a booking starts a simulated briefing whose doctor
  // asks two sample questions 15 seconds later.
  const briefings = new Map();
  const SAMPLE_QUESTIONS = ['Are you taking any medicines right now? If yes, which ones?', 'Have you had this problem before?'];
  r.get('/briefings/:bookingId', (req, res) => {
    let b = briefings.get(req.params.bookingId);
    if (!b) briefings.set(req.params.bookingId, b = { readyAt: Date.now() + 15e3, answers: [] });
    const ready = Date.now() >= b.readyAt;
    res.json({ bookingId: req.params.bookingId, status: ready ? 'complete' : 'pending', questions: ready ? SAMPLE_QUESTIONS : [], answers: b.answers });
  });
  r.post('/briefings/:bookingId/answers', (req, res) => {
    const b = briefings.get(req.params.bookingId);
    const answers = req.body && req.body.answers;
    if (!b || Date.now() < b.readyAt) return res.status(404).json({ error: 'no_open_questions' });
    if (!Array.isArray(answers) || !answers.every((a) => a && SAMPLE_QUESTIONS.includes(a.question) && typeof a.answer === 'string' && a.answer.trim()))
      return res.status(400).json({ error: 'invalid_answers' });
    for (const a of answers) {
      b.answers = b.answers.filter((x) => x.question !== a.question).concat({ question: a.question, answer: a.answer.trim() });
      console.log(`[voice-fixture] patient answered booking=${req.params.bookingId} "${a.question}" -> "${a.answer.trim()}"`);
    }
    res.json({ bookingId: req.params.bookingId, status: 'complete', questions: SAMPLE_QUESTIONS, answers: b.answers, savedToRecord: false });
  });

  // Post-visit debrief. The fixture clinic never calls the doctor, so the first
  // poll after the visit starts a simulated debrief that completes 15 s later
  // with clearly labelled sample instructions and a follow-up in 7 days.
  const debriefs = new Map();
  r.get('/debriefs/:bookingId', (req, res) => {
    let d = debriefs.get(req.params.bookingId);
    if (!d) debriefs.set(req.params.bookingId, d = { readyAt: Date.now() + 15e3 });
    if (Date.now() < d.readyAt) return res.json({ bookingId: req.params.bookingId, status: 'pending' });
    res.json({ bookingId: req.params.bookingId, status: 'complete', doctor: null,
      instructions: 'Simulated debrief (not real medical advice): follow what the doctor told you at the visit, and contact the clinic if things get worse.',
      followup: { status: 'scheduled', dueAt: new Date(d.readyAt + 7 * 864e5).toISOString() } });
  });

  // Stand-ins for PR 4's Cal.com callbacks and emergency contacts.
  const scheduled = [];
  r.get('/scheduled-calls/slots', (req, res) => {
    const base = Math.ceil(Date.now() / 1800e3) * 1800e3 + 3600e3;
    res.json({ slots: [0, 1, 2, 5].map((h) => new Date(base + h * 3600e3).toISOString()) });
  });
  r.post('/scheduled-calls', (req, res) => {
    const { intakeId, start, phone } = req.body || {};
    req.intakeId = intakeId;
    if (!Number.isFinite(Date.parse(start)) || !/^\+[1-9]\d{7,14}$/.test(phone || '')) return res.status(400).json({ error: 'invalid_input' });
    const rec = { uid: 'cal-' + (scheduled.length + 1), startsAt: new Date(start).toISOString(), state: 'simulated', intakeId,
      phone: phone.slice(0, 3) + '****' + phone.slice(-3) };
    scheduled.push(rec);
    res.status(201).json(rec);
  });
  r.get('/scheduled-calls', (req, res) => {
    // Fixture: a booked callback "completes" one minute after its slot starts.
    for (const c of scheduled) {
      if (c.state === 'simulated' && Date.now() > Date.parse(c.startsAt) + 60e3) {
        Object.assign(c, { state: 'completed', summary: 'Right knee pain since Saturday, worse on stairs.', unknowns: ['Medicines'] });
      }
    }
    res.json({ enabled: true, calls: scheduled });
  });
  r.get('/emergency', (req, res) => res.json({
    message: 'This could be an emergency. Call an ambulance now. MediMitra cannot dispatch one for you.',
    contacts: [
      { id: 'ambulance', label: 'Ambulance (108)', tel: '108', href: 'tel:108' },
      { id: 'emergency', label: 'Emergency (112)', tel: '112', href: 'tel:112' },
    ],
  }));

  r.get('/intakes/:id', (req, res) => {
    const rec = intakes.get(req.params.id);
    if (!rec) return res.status(404).json({ error: 'not_found' });
    res.json(publicView(rec));
  });

  return r;
};

function publicView(rec) {
  const out = { intakeId: rec.intakeId, status: rec.status, mode: rec.mode };
  if (rec.status === 'complete') { out.summary = rec.summary; out.unknowns = rec.unknowns; }
  if (rec.status === 'failed') out.error = rec.error;
  return out;
}

function textSummary(concern, details) {
  // A sends an AI-drafted or patient-worded details line; use it as-is when present.
  const parts = (String(details || '').trim() ? [details] : [concern]).map((s) => String(s || '').trim().replace(/[.\s]+$/, '')).filter(Boolean);
  return parts.join('. ') + '.';
}

function guessUnknowns(details) {
  const d = String(details || '').toLowerCase();
  const out = [];
  if (!/medic|tablet|pill|drug/.test(d)) out.push('Medicines');
  if (!/injur|surgery|before|previous/.test(d)) out.push('Previous injuries');
  return out;
}
