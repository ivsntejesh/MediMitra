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

function nextPrompt({ concern, turns, language, stage, callSummary }) {
  const lang = LANG[language] || 'English';
  const goal = stage === 'text'
    ? 'Goal: the patient is continuing in chat instead of a call. Find the single most useful missing fact for the doctor.'
    : 'Goal: this is the first part of the chat, before a short call. Ask ONLY about these, in this order, skipping any already known: (0) if the complaint is vague, such as not feeling well or feeling weak, first ask what they are feeling, (1) when it started, (2) left or right, only for pain or a problem in a paired body part such as a knee, arm, leg, ear, eye, hand or foot, unless the patient already said which or "both", (3) what it stops them doing. Do not ask about getting better or worse, other symptoms, medicines or past problems in this part; the call or the next part covers those.';
  const doneRule = stage === 'text'
    ? 'Set done true, with an empty question, when start, change over time, medicines and past problems are all known. Do not keep asking about other symptoms once those four are known.'
    : 'Set done true, with an empty question, as soon as (0) if it applies, (1), (2) if it applies, and (3) are known. Never finish a knee, arm, leg, ear, eye, hand or foot complaint without knowing the side, and never finish a vague complaint without knowing what they are feeling.';
  const system = `${RULES}
${goal}
Useful facts: when it started; getting better or worse; the spot or side, ONLY for pain or a problem in one body part; other symptoms; what it stops them doing; current medicines; similar problems before.
Never ask which side or where for whole-body problems such as fever, cough, tiredness or feeling unwell. If the patient said "both", the side is known. If the complaint is vague, ask what they are feeling.
A duration in the concern (such as "for 3 days") means the start is already known; do not ask it again.
Emergencies also include: coughing or vomiting blood, blood in stool, one-sided weakness or face droop, sudden trouble speaking, a fit, or a very drowsy child. Set redFlag true for these even if the patient sounds calm. Ordinary pain, fever, rash or a small cut alone is not an emergency.
Fill the JSON fields in order. Decide "redFlag" first. First list in "known" every fact already given, then in "missing" the useful facts not in "known", then ask about the most important missing one.
${doneRule}
Quick replies must directly answer the question.
To ask about impact, use the meaning "What does it stop you from doing?" (translated naturally), never "What stops you from doing now?".
${callSummary ? 'The patient already had a call. "callSummary" is what that call recorded, and it was already screened for emergencies. Use it only as known facts. Set redFlag only for something new the patient says in "conversation", never because of callSummary, the concern or anything still unknown.\n' : ''}Return only JSON: {"redFlag": boolean, "known": string[] (short, English), "missing": string[] (short, English, max 3), "question": string, "quickReplies": string[] (2 to 4, each under 5 words), "done": boolean}
Language: "known" and "missing" are in English, but "question" and "quickReplies" MUST be in ${lang}, in its own script, even when the patient wrote in English.`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(callSummary ? { concern, callSummary, conversation: turns } : { concern, conversation: turns }) },
  ];
}

function summaryPrompt({ concern, turns, callSummary }) {
  return [
    { role: 'system', content: `${RULES}\nWrite a handoff for the doctor and for the clinic's voice assistant, in English, using only what the patient said${callSummary ? ' plus the earlier call summary in "callSummary"; merge them into one summary' : ''}.\nReturn only JSON: {"summary": string (one or two short sentences, third person, e.g. "Right knee pain since Saturday, worse on stairs."), "unknowns": string[] (important facts not yet known, e.g. "Medicines", max 4)}` },
    { role: 'user', content: JSON.stringify(callSummary ? { concern, callSummary, conversation: turns } : { concern, conversation: turns }) },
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
        max_tokens: 600,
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
    const input = { concern: str(body.concern, 300), turns: cleanTurns(body.turns), language: str(body.language, 5) || 'en', stage: body.stage === 'text' ? 'text' : 'first', callSummary: str(body.callSummary, 1000) };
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
    const input = { concern: str(body.concern, 300), turns: cleanTurns(body.turns), callSummary: str(body.callSummary, 1000) };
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
