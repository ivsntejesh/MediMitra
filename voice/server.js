'use strict';
const express = require('express');
const {createHash,timingSafeEqual} = require('node:crypto');
const {bolnaClient,interpretIntake,E164} = require('./bolna.js');
const digest = value=>createHash('sha256').update(value).digest('hex');
const sameSecret = (a,b)=>typeof a==='string' && typeof b==='string' && timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const validId = x => typeof x === 'string' && /^[\w-]{1,100}$/.test(x);
const validText = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 1000;

// VOICE_MODE=live places real Bolna calls, only to the test numbers in .env.
// Anything else (the default) keeps the simulated calls.
function liveConfig(env) {
  if ((env.VOICE_MODE || 'mock') !== 'live') return null;
  const required = ['BOLNA_API_KEY','BOLNA_INTAKE_AGENT_ID','BOLNA_BRIEFING_AGENT_ID','TEST_PATIENT_PHONE','TEST_DOCTOR_PHONE'];
  const missing = required.filter(k=>!env[k]);
  if (missing.length) throw new Error('VOICE_MODE=live needs '+missing.join(', '));
  for (const k of ['TEST_PATIENT_PHONE','TEST_DOCTOR_PHONE','BOLNA_FROM_NUMBER'])
    if (env[k] && !E164.test(env[k])) throw new Error(k+' must be in E.164 format, e.g. +919876543210');
  return {
    intakeAgentId: env.BOLNA_INTAKE_AGENT_ID, briefingAgentId: env.BOLNA_BRIEFING_AGENT_ID,
    patientPhone: env.TEST_PATIENT_PHONE, doctorPhone: env.TEST_DOCTOR_PHONE, fromNumber: env.BOLNA_FROM_NUMBER || undefined,
    // Call timeout (5 min) + ringing + Bolna's post-call extraction.
    giveUpMs: Number(env.LIVE_INTAKE_TIMEOUT_MS) || 10*60000,
  };
}

function createApp({env=process.env, fetcher=globalThis.fetch, memory, now=Date.now, mockDelayMs=3000, log=console}={}) {
  const live = liveConfig(env);
  const bolna = live ? bolnaClient({apiKey:env.BOLNA_API_KEY, baseUrl:env.BOLNA_API_URL || undefined, fetcher}) : null;
  if (memory === undefined) {
    memory = env.MEMORY_URL
      ? import('../memory/client.js').then(({memoryClient})=>memoryClient({url:env.MEMORY_URL,token:env.MEMORY_TOKEN,patientId:env.MEMORY_PATIENT_ID}))
      : Promise.resolve(null);
    memory.catch(()=>{}); // Reported per request as memory_unavailable.
  }
  const app = express();
  app.locals.followups = require('./followup-worker').followupWorker({env,fetcher,bolna,log});
  app.use(express.json({ limit: '16kb' }));
  require('./consultation-report')(app,{env,bolna});
  const intakes = new Map();
  const briefings = new Map();
  require('./matching-tools.js')(app);
  require('./discovery-tool.js')(app,{env,fetcher});
  require('./book-matched.js')(app,id=>intakes.get(id)?.patientId);
  require('./booking-tools.js')(app, {env, fetcher, intakes});

  // Shared memory scoped to the intake's patient (channel-specific IDs).
  async function memoryFor(patientId) {
    const base = await memory;
    return base && patientId ? base.forPatient(patientId) : base;
  }

  function view(record) {
    const out = { intakeId: record.intakeId, status: record.status, mode: record.mode };
    if (record.status === 'complete') {
      out.summary = record.summary; out.unknowns = record.unknowns;
      if (record.possibleEmergency) out.possibleEmergency = true;
    }
    if (record.booking) out.booking = record.booking; // Booked during the call through C.
    if (record.status === 'failed') out.error = record.error;
    return out;
  }

  // Checks Bolna for a pending live intake. A polls every 2 s, so checks are
  // throttled and shared between concurrent requests.
  function refresh(record) {
    if (record.checking) return record.checking;
    if (now() - (record.checkedAt || 0) < 1500) return Promise.resolve();
    record.checking = (async()=>{
      try {
        const result = interpretIntake(await bolna.getExecution(record.executionId));
        if (record.status !== 'pending') return;
        if (result.state === 'complete') {
          try {
            const shared = await memoryFor(record.patientId);
            if (shared) await shared.update(record.intakeId, result.summary, 'call-'+digest(record.executionId));
          } catch { log.error('[voice] could not save call summary to memory', record.intakeId); }
          Object.assign(record, {status:'complete', summary:result.summary, unknowns:result.unknowns,
            corrections:result.corrections, possibleEmergency:result.possibleEmergency});
          log.log('[voice] intake complete', record.intakeId);
        } else if (result.state === 'failed') {
          Object.assign(record, {status:'failed', error:result.error});
          log.log('[voice] intake failed', record.intakeId, result.error);
        }
      } catch (err) {
        log.error('[voice] execution check failed', record.intakeId, err.message);
      } finally {
        record.checkedAt = now();
        record.checking = null;
        if (record.status === 'pending' && now() - record.startedAt > live.giveUpMs)
          Object.assign(record, {status:'failed', error:'timeout'});
      }
    })();
    return record.checking;
  }

  app.get('/health', (_, res) => res.json({ ok: true, mode: live ? 'live' : 'mock' }));

  app.post('/intakes', async (req, res) => {
    const { intakeId, concern, details, language, consent, patientId } = req.body || {};
    if (!validId(intakeId) || !validText(concern) || !validText(language) || typeof consent !== 'boolean' || (details != null && typeof details !== 'string') || (patientId != null && !validId(patientId))) {
      return res.status(400).json({ error: 'invalid_input' });
    }
    const existing = intakes.get(intakeId);
    if (existing && existing.patientId !== patientId) return res.status(409).json({error:'intake_patient_mismatch'});
    // Retries never redial, except after a live call that failed.
    if (consent && existing && existing.status !== 'failed') return res.status(202).json(view(existing));
    try {
      const shared=await memoryFor(patientId);
      if (shared && patientId) await shared.setLanguage?.(language).catch(()=>{});
      if(shared) {
        const report=[concern,details].filter(Boolean).join('. ');
        await shared.update(intakeId,report,'intake-'+digest(intakeId+'\n'+report));
      }
    } catch { return res.status(503).json({error:'memory_unavailable'}); }
    if (!consent) {
      const record = { intakeId, patientId, status: 'complete', mode: 'text', summary: (details?.trim() || concern).trim(), unknowns: [], concern, language };
      intakes.set(intakeId, record);
      return res.status(202).json(view(record));
    }
    if (live) {
      const record = { intakeId, patientId, status: 'pending', mode: 'live', startedAt: now(), concern, language };
      intakes.set(intakeId, record);
      try {
        record.executionId = await bolna.placeCall({
          agentId: live.intakeAgentId, to: live.patientPhone, from: live.fromNumber, language,
          userData: { intake_id: intakeId, concern: concern.trim(), details: (details || '').trim(), language },
        });
      } catch (err) {
        intakes.delete(intakeId);
        log.error('[voice] intake call not started', intakeId, err.message, err.detail || '');
        return res.status(502).json({ error: 'call_not_started' });
      }
      log.log('[voice] intake call queued', intakeId);
      return res.status(202).json(view(record));
    }
    const record = { intakeId, patientId, status: 'pending', mode: 'mock', concern, language };
    intakes.set(intakeId, record);
    log.log('[voice] intake', intakeId, 'mock');
    setTimeout(() => {
      if (intakes.get(intakeId) !== record || record.status !== 'pending') return;
      record.status = 'complete';
      record.summary = concern.toLowerCase().includes('knee')
        ? 'Right knee pain since Saturday, worse on stairs.'
        : [concern, details].filter(Boolean).join('. ');
      record.unknowns = ['Medicines'];
    }, mockDelayMs).unref?.();
    res.status(202).json(view(record));
  });

  // Normalized provider callback. A Bolna webhook adapter must authenticate the
  // provider and translate its payload before calling this endpoint. Live mode
  // polls Bolna instead, so port 3001 can stay on loopback.
  app.post('/callbacks/completed',async(req,res)=>{
    const secret=env.VOICE_CALLBACK_SECRET;
    if(!secret || !sameSecret(req.headers.authorization,'Bearer '+secret))
      return res.status(401).json({error:'unauthorized'});
    const {intakeId,callId,summary}=req.body||{};
    if(!validId(intakeId)||!validId(callId)||!validText(summary)||!intakes.has(intakeId))
      return res.status(400).json({error:'invalid_callback'});
    try {
      const shared=await memoryFor(intakes.get(intakeId).patientId);
      if(!shared) return res.status(503).json({error:'memory_unavailable'});
      await shared.update(intakeId,summary,'call-'+digest(callId));
      const record=intakes.get(intakeId);
      record.status='complete'; record.summary=summary;
      return res.json({ok:true});
    } catch { return res.status(503).json({error:'memory_unavailable'}); }
  });

  app.get('/intakes/:id', async (req, res) => {
    const record = intakes.get(req.params.id);
    if (!record) return res.status(404).json({ error: 'not_found' });
    if (record.mode === 'live' && record.status === 'pending' && record.executionId) await refresh(record);
    res.json(view(record));
  });

  app.post('/briefings', async (req, res) => {
    const { bookingId, intakeId, brief } = req.body || {};
    if (!validId(bookingId) || !validId(intakeId) || !validText(brief)) return res.status(400).json({ error: 'invalid_input' });
    if (!live) {
      if (!briefings.has(bookingId)) {
        briefings.set(bookingId, { intakeId, brief });
        log.log('[voice] simulated briefing', bookingId);
      }
      return res.status(202).json({ bookingId, status: 'simulated', mode: 'mock' });
    }
    // One call per booking. Concurrent retries share the same attempt.
    let entry = briefings.get(bookingId);
    if (!entry) {
      entry = { intakeId, brief };
      entry.call = bolna.placeCall({
        agentId: live.briefingAgentId, to: live.doctorPhone, from: live.fromNumber,
        userData: { booking_id: bookingId, brief },
      }).then(id => { entry.executionId = id; log.log('[voice] briefing call queued', bookingId); }, err => {
        // A definite rejection allows "Brief now" to retry. If Bolna's answer was
        // lost, the call may exist, so never redial that booking.
        if (!err.uncertain) briefings.delete(bookingId);
        log.error('[voice] briefing call not started', bookingId, err.message, err.detail || '');
        throw err;
      });
      entry.call.catch(()=>{});
      briefings.set(bookingId, entry);
    }
    try {
      await entry.call;
      return res.status(202).json({ bookingId, status: 'queued', mode: 'live' });
    } catch (err) {
      return res.status(502).json({ error: err.uncertain ? 'briefing_status_unknown' : 'briefing_not_started' });
    }
  });

  // Patient-chosen callback slots (Cal.com) dialled by the Bolna agent.
  const { scheduledCalls } = require('./scheduled-calls');
  const callbacks = scheduledCalls({
    env, bolna, interpret: interpretIntake,
    bookingFor: intakeId => intakes.get(intakeId)?.booking || null,
    onResult: async (rec, result) => {
      const record = rec.intakeId ? intakes.get(rec.intakeId) : null;
      const shared = await memoryFor(record?.patientId);
      if (shared && rec.intakeId && rec.executionId)
        await shared.update(rec.intakeId, result.summary, 'call-' + digest(rec.executionId));
      if (record) Object.assign(record, { summary: result.summary, unknowns: result.unknowns,
        possibleEmergency: result.possibleEmergency });
    },
    contextFor: async intakeId => {
      const record = intakeId ? intakes.get(intakeId) : null;
      if (!record) return {};
      const shared = await memoryFor(record.patientId).catch(() => null);
      const ctx = shared ? await shared.context().catch(() => null) : null;
      const history = (ctx?.entries || []).map(e => e.source + ': ' + e.text).join('\n');
      return { summary: record?.summary, concern: record?.concern, language: record?.language, history };
    },
  });
  callbacks.routes(app);
  app.locals.callbacks = callbacks; // Polling starts only when run as the service.
  // Emergency: real numbers only, no simulated ambulance booking.
  const { emergencyRoutes } = require('./emergency');
  emergencyRoutes(app);

  return app;
}

module.exports = { createApp };

if (require.main === module) {
  const app = createApp();
  app.locals.callbacks.start();
  app.locals.followups.start();
  const mode = (process.env.VOICE_MODE || 'mock') === 'live' ? 'live' : 'mock';
  app.listen(Number(process.env.PORT || 3001), '127.0.0.1', () => console.log(`[voice] ${mode} service ready`));
}
