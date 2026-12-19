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
