'use strict';
// Smart follow-ups for the patient chat, via Sarvam token factory
// (OpenAI-style /v2/chat/completions). Default model sarvam-105b (Indic-first);
// set SARVAM_MODEL=gemma4 for Gemma 4 31B.
// The key stays server-side. Any error or timeout returns 503; the browser
// retries and offers "Try again". Scripted questions only when no key is set.
const express = require('express');

const BASE = process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai';
const MODEL = process.env.SARVAM_MODEL || 'sarvam-105b';
// Reasoning adds latency; keep it off for chat turns unless asked.
// gemma4 has it off by default and takes no "none" value, so omit it there.
const REASONING = process.env.SARVAM_REASONING || (MODEL === 'gemma4' ? '' : 'none');
const NEXT_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 8000);
const SUMMARY_TIMEOUT_MS = Number(process.env.AI_SUMMARY_TIMEOUT_MS || 10000);

const LANG = { en: 'English', hi: 'Hindi', kn: 'Kannada', ta: 'Tamil', te: 'Telugu' };

const RULES = `You are MediMitra, a clinic intake assistant in India. You help a patient get booked with a doctor.
Hard rules:
- Never diagnose, name a likely condition, suggest treatment or medicine, or reassure that something is fine.
- Use simple everyday words a patient would use in that language, and the correct common word for body parts.
- Ask exactly ONE short question at a time, in plain everyday words (max 20 words).
- Never ask again for something the patient already said.
- Only use facts the patient actually gave. Never invent details.
- If anything suggests an emergency (chest pain, trouble breathing, fainting, heavy bleeding, stroke signs, self-harm), set redFlag true.`;

function nextPrompt({ concern, turns, language, stage }) {
  const lang = LANG[language] || 'English';
  const goal = stage === 'text'
    ? 'The patient chose to continue in chat instead of a call. Fill the most important remaining gaps for the doctor, such as exact location or side, getting better or worse, current medicines, and previous episodes or injuries.'
    : 'Find out what the doctor most needs first: when it started, where exactly (side), and what it stops the patient doing.';
  return [
    { role: 'system', content: `${RULES}\nGoal: ${goal}\nReply in ${lang}.\nReturn only JSON: {"question": string, "quickReplies": string[] (2 to 4 short answers the patient might tap, each under 5 words, in ${lang}), "done": boolean (true when the goal facts are covered; then question may be empty), "redFlag": boolean}` },
    { role: 'user', content: JSON.stringify({ concern, conversation: turns }) },
  ];
}

function summaryPrompt({ concern, turns }) {
  return [
    { role: 'system', content: `${RULES}\nWrite a handoff for the doctor and for the clinic's voice assistant, in English, using only what the patient said.\nReturn only JSON: {"summary": string (one or two short sentences, third person, e.g. "Right knee pain since Saturday, worse on stairs."), "unknowns": string[] (important facts not yet known, e.g. "Medicines", max 4)}` },
    { role: 'user', content: JSON.stringify({ concern, conversation: turns }) },
  ];
}

async function complete(messages, timeoutMs) {
  const key = process.env.SARVAM_API_KEY;
  if (!key) throw Object.assign(new Error('no_key'), { code: 'no_key' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/v2/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'api-subscription-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.3,
        max_tokens: 400,
        response_format: { type: 'json_object' },
        ...(REASONING ? { reasoning_effort: REASONING } : {}),
      }),
    });
    if (!res.ok) throw Object.assign(new Error(`upstream_${res.status}`), { code: `upstream_${res.status}` });
    const data = await res.json();
    const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    return parseJson(text);
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text) {
  if (typeof text !== 'string') throw new Error('bad_output');
  const m = text.match(/\{[\s\S]*\}/); // tolerate ```json fences
  if (!m) throw new Error('bad_output');
  return JSON.parse(m[0]);
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function cleanTurns(turns) {
  if (!Array.isArray(turns)) return [];
  return turns.slice(-12).map((t) => ({ q: str(t && t.q, 300), a: str(t && t.a, 500) }));
}

module.exports = function aiRouter() {
  const r = express.Router();
  r.use(express.json({ limit: '32kb' }));

  r.post('/next', async (req, res) => {
    const body = req.body || {};
    const input = { concern: str(body.concern, 300), turns: cleanTurns(body.turns), language: str(body.language, 5) || 'en', stage: body.stage === 'text' ? 'text' : 'first' };
    if (!input.concern) return res.status(400).json({ error: 'invalid_input' });
    const t0 = Date.now();
    try {
      const out = await complete(nextPrompt(input), NEXT_TIMEOUT_MS);
      // No question and not explicitly done = bad output; let the browser retry.
      if (!str(out.question, 200) && out.done !== true) throw new Error('bad_output');
      const reply = {
        question: str(out.question, 200),
        quickReplies: Array.isArray(out.quickReplies) ? out.quickReplies.map((q) => str(q, 40)).filter(Boolean).slice(0, 4) : [],
        done: Boolean(out.done) || !str(out.question, 200),
        redFlag: Boolean(out.redFlag),
      };
      console.log(`[ai] next ${Date.now() - t0}ms done=${reply.done} redFlag=${reply.redFlag}`);
      res.json(reply);
    } catch (err) {
      console.log(`[ai] next failed (${err.code || err.name || err.message}) ${Date.now() - t0}ms`);
      res.status(503).json({ error: 'ai_unavailable' });
    }
  });

  r.post('/summary', async (req, res) => {
    const body = req.body || {};
    const input = { concern: str(body.concern, 300), turns: cleanTurns(body.turns) };
    if (!input.concern) return res.status(400).json({ error: 'invalid_input' });
    const t0 = Date.now();
    try {
      const out = await complete(summaryPrompt(input), SUMMARY_TIMEOUT_MS);
      const summary = str(out.summary, 400);
      if (!summary) throw new Error('bad_output');
      const unknowns = Array.isArray(out.unknowns) ? out.unknowns.map((u) => str(u, 40)).filter(Boolean).slice(0, 4) : [];
      console.log(`[ai] summary ${Date.now() - t0}ms`);
      res.json({ summary, unknowns });
    } catch (err) {
      console.log(`[ai] summary failed (${err.code || err.name || err.message}) ${Date.now() - t0}ms`);
      res.status(503).json({ error: 'ai_unavailable' });
    }
  });

  return r;
};

module.exports.enabled = () => Boolean(process.env.SARVAM_API_KEY);
