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
