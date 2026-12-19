'use strict';
const express = require('express');
const app = express();
app.use(express.json({ limit: '16kb' }));
const intakes = new Map();
const briefings = new Map();
const validId = x => typeof x === 'string' && /^[\w-]{1,100}$/.test(x);
const validText = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 1000;
app.get('/health', (_, res) => res.json({ ok: true }));
app.post('/intakes', (req, res) => {
  const { intakeId, concern, details, language, consent } = req.body || {};
  if (!validId(intakeId) || !validText(concern) || !validText(language) || typeof consent !== 'boolean' || (details != null && typeof details !== 'string')) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const existing = intakes.get(intakeId);
  if (consent && existing) return res.status(202).json(existing);
  if (!consent) {
    const record = { intakeId, status: 'complete', mode: 'text', summary: (details?.trim() || concern).trim(), unknowns: [] };
    intakes.set(intakeId, record);
    return res.status(202).json(record);
  }
  const record = { intakeId, status: 'pending', mode: 'mock' };
  intakes.set(intakeId, record);
  console.log('[voice] intake', intakeId, 'mock');
  setTimeout(() => {
    if (intakes.get(intakeId) !== record) return;
    record.status = 'complete';
    record.summary = concern.toLowerCase().includes('knee')
      ? 'Right knee pain since Saturday, worse on stairs.'
      : [concern, details].filter(Boolean).join('. ');
    record.unknowns = ['Medicines'];
  }, 3000);
  res.status(202).json(record);
});
app.get('/intakes/:id', (req, res) => {
  const record = intakes.get(req.params.id);
  if (!record) return res.status(404).json({ error: 'not_found' });
  res.json(record);
});
app.post('/briefings', (req, res) => {
  const { bookingId, intakeId, brief } = req.body || {};
  if (!validId(bookingId) || !validId(intakeId) || !validText(brief)) return res.status(400).json({ error: 'invalid_input' });
  if (!briefings.has(bookingId)) {
    briefings.set(bookingId, { intakeId, brief });
    console.log('[voice] simulated briefing', bookingId);
  }
  res.status(202).json({ bookingId, status: 'simulated', mode: 'mock' });
});
app.listen(Number(process.env.PORT || 3001), '127.0.0.1', () => console.log('[voice] mock service ready'));
