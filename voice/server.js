'use strict';
const express = require('express');
const {createHash,timingSafeEqual} = require('node:crypto');
const digest = value=>createHash('sha256').update(value).digest('hex');
const sameSecret = (a,b)=>typeof a==='string' && typeof b==='string' && timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const app = express();
app.use(express.json({ limit: '16kb' }));
require('./matching-tools.js')(app);
require('./book-matched.js')(app,id=>intakes.get(id)?.patientId);
const memory = process.env.MEMORY_URL ? import('../memory/client.js').then(({memoryClient})=>memoryClient()) : Promise.resolve(null);
const intakes = new Map();
const briefings = new Map();
const callContexts = new Map();
const validId = x => typeof x === 'string' && /^[\w-]{1,100}$/.test(x);
const validText = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 1000;
app.get('/health', (_, res) => res.json({ ok: true }));
app.post('/intakes', async (req, res) => {
  const { intakeId, concern, details, language, consent, patientId } = req.body || {};
  if (!validId(intakeId) || !validText(concern) || !validText(language) || typeof consent !== 'boolean' || (details != null && typeof details !== 'string')) {
    return res.status(400).json({ error: 'invalid_input' });
  }
  const existing = intakes.get(intakeId);
  if(existing && existing.patientId!==patientId) return res.status(409).json({error:'intake_patient_mismatch'});
  if (consent && existing) return res.status(202).json(existing);
  try {
    const base=await memory;
    const shared=base && patientId ? base.forPatient(patientId) : base;
    if(shared) {
      // Retrieve context before starting the call and persist the submitted report.
      const context=await shared.context();
      callContexts.set(intakeId,context); // Private input for the voice-provider adapter.
      const report=[concern,details].filter(Boolean).join('. ');
      await shared.update(intakeId,report,'intake-'+digest(intakeId+'\n'+report));
    }
  } catch { return res.status(503).json({error:'memory_unavailable'}); }
  if (!consent) {
    const record = { intakeId, patientId, status: 'complete', mode: 'text', summary: (details?.trim() || concern).trim(), unknowns: [], concern, language };
    intakes.set(intakeId, record);
    return res.status(202).json(record);
  }
  const record = { intakeId, patientId, status: 'pending', mode: 'mock', concern, language };
  intakes.set(intakeId, record);
  console.log('[voice] intake', intakeId, 'mock');
  setTimeout(() => {
    if (intakes.get(intakeId) !== record || record.status !== 'pending') return;
    record.status = 'complete';
    record.summary = concern.toLowerCase().includes('knee')
      ? 'Right knee pain since Saturday, worse on stairs.'
      : [concern, details].filter(Boolean).join('. ');
    record.unknowns = ['Medicines'];
  }, 3000);
  res.status(202).json(record);
});
// Normalized provider callback. A Bolna webhook adapter must authenticate the
// provider and translate its payload before calling this endpoint.
app.post('/callbacks/completed',async(req,res)=>{
  const secret=process.env.VOICE_CALLBACK_SECRET;
  if(!secret || !sameSecret(req.headers.authorization,'Bearer '+secret))
    return res.status(401).json({error:'unauthorized'});
  const {intakeId,callId,summary}=req.body||{};
  if(!validId(intakeId)||!validId(callId)||!validText(summary)||!intakes.has(intakeId))
    return res.status(400).json({error:'invalid_callback'});
  try {
    const base=await memory;
    const shared=base && intakes.get(intakeId)?.patientId ? base.forPatient(intakes.get(intakeId).patientId) : base;
    if(!shared) return res.status(503).json({error:'memory_unavailable'});
    await shared.update(intakeId,summary,'call-'+digest(callId));
    const record=intakes.get(intakeId);
    record.status='complete'; record.summary=summary;
    return res.json({ok:true});
  } catch { return res.status(503).json({error:'memory_unavailable'}); }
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
// Patient-chosen callback slots (Cal.com) dialled by the Bolna agent.
const { scheduledCalls } = require('./scheduled-calls');
const callbacks = scheduledCalls({
  contextFor: async intakeId => {
    const record = intakeId ? intakes.get(intakeId) : null;
    const base = await memory.catch(() => null);
    const shared = base && record?.patientId ? base.forPatient(record.patientId) : base;
    const ctx = shared ? await shared.context().catch(() => null) : null;
    const history = (ctx?.entries || []).map(e => e.source + ': ' + e.text).join('\n');
    return { summary: record?.summary, concern: record?.concern, language: record?.language, history };
  },
});
callbacks.routes(app);
callbacks.start();
// Emergency: real numbers only, no simulated ambulance booking.
const { emergencyRoutes } = require('./emergency');
emergencyRoutes(app);
app.listen(Number(process.env.PORT || 3001), '127.0.0.1', () => console.log('[voice] mock service ready'));
