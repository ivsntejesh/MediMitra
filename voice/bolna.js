'use strict';
// Thin client for Bolna's REST API (https://www.bolna.ai/docs/api-reference).
// POST /call places an outbound call; GET /executions/{id} reports on it.
// Extraction results only appear once the execution reaches `completed`
// (`call-disconnected` comes first and is not final).

const FAILED_STATUSES = new Set(['no-answer', 'busy', 'failed', 'canceled', 'stopped', 'error', 'balance-low']);
const AGENT_LANGUAGES = new Set(['en', 'hi', 'ta', 'te', 'kn']);
const E164 = /^\+[1-9]\d{6,14}$/;

function bolnaClient({ apiKey, baseUrl = 'https://api.bolna.ai', fetcher = globalThis.fetch, timeoutMs = 10000 }) {
  if (!apiKey) throw new Error('BOLNA_API_KEY is required');
  async function request(method, path, body) {
    let response;
    try {
      response = await fetcher(baseUrl + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: 'Bearer ' + apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (cause) {
      // No response: Bolna may or may not have acted on the request.
      const err = new Error('bolna_unreachable');
      err.uncertain = true;
      err.cause = cause;
      throw err;
    }
    let data = null;
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const err = new Error('bolna_http_' + response.status);
      err.status = response.status;
      err.detail = typeof data?.message === 'string' ? data.message : undefined;
      throw err;
    }
    return data;
  }
  return {
    // Returns Bolna's execution_id. `language` opens the call in the patient's
    // chosen language (agent_data.language); if Bolna rejects that override the
    // call is retried once without it, so it opens in the agent's default.
    async placeCall({ agentId, to, from, userData, language }) {
      const body = { agent_id: agentId, recipient_phone_number: to, user_data: userData };
      if (from) body.from_phone_number = from;
      if (AGENT_LANGUAGES.has(language)) body.agent_data = { language };
      let data;
      try {
        data = await request('POST', '/call', body);
      } catch (err) {
        if (err.status !== 400 || !body.agent_data) throw err;
        delete body.agent_data; // A 400 means nothing was queued, so retrying is safe.
        data = await request('POST', '/call', body);
      }
      if (typeof data?.execution_id !== 'string' || !data.execution_id) {
        const err = new Error('bolna_no_execution_id');
        err.uncertain = true;
        throw err;
      }
      return data.execution_id;
    },
    getExecution: (executionId) => request('GET', '/executions/' + encodeURIComponent(executionId)),
  };
}

// Flattens extracted_data ({category: {extraction: result}}) into
// {normalized_extraction_name: value}, skipping unanswered extractions.
function extractions(extracted) {
  const out = {};
  if (!extracted || typeof extracted !== 'object') return out;
  for (const category of Object.values(extracted)) {
    if (!category || typeof category !== 'object') continue;
    for (const [name, result] of Object.entries(category)) {
      if (!result || typeof result !== 'object' || result.status === 'skipped') continue;
      const value = result.objective ?? result.subjective;
      if (value == null) continue;
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (!(key in out)) out[key] = value;
    }
  }
  return out;
}

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : '');
const NONE = /^(none|nothing|nil|n\/?a|no|-|\[\])?$/i;
function list(v) {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]/) : [];
  return items.map((s) => String(s).trim().replace(/^[-*•]\s*/, '').slice(0, 200))
    .filter((s) => s && !NONE.test(s)).slice(0, 10);
}
// 'yes' | 'no' | 'not_sure' from the "in person appointment" extraction.
function choice(v) {
  if (v === true || v === false) return v ? 'yes' : 'no';
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return s === 'yes' ? 'yes' : s === 'no' ? 'no' : 'not_sure';
}
const yes = (v) => v === true || (typeof v === 'string' && /^(yes|true|y)$/i.test(v.trim()));

// Maps an execution to the intake contract. Never fills in answers that the
// call did not produce: no summary means the intake failed.
function interpretIntake(execution) {
  const status = execution?.status;
  if (FAILED_STATUSES.has(status)) return { state: 'failed', error: execution.termination_reason || status };
  // call-disconnected: the patient hung up and Bolna is still writing the extraction.
  if (status !== 'completed') return status === 'call-disconnected' ? { state: 'pending', callEnded: true } : { state: 'pending' };
  if (execution.answered_by_voice_mail || execution.termination_reason === 'voicemail_reached') {
    return { state: 'failed', error: 'voicemail' };
  }
  const fields = extractions(execution.extracted_data);
  const possibleEmergency = yes(fields.possible_emergency);
  const emergencyReason = text(fields.emergency_reason).slice(0, 300);
  let summary = text(fields.summary) || text(execution.summary);
  const stoppedEarly = !summary && possibleEmergency;
  // An emergency can end the call before the read-back. Report that rather
  // than failing, so the patient sees the emergency advice and the doctor is told.
  if (!summary && possibleEmergency) summary = 'The call stopped early for a possible emergency' + (emergencyReason ? ': ' + emergencyReason.replace(/[.\s]+$/, '') : '') + '.';
  if (!summary) return { state: 'failed', error: 'no_summary' };
  return {
    state: 'complete', summary, emergencyReason, stoppedEarly,
    unknowns: list(fields.unknowns),
    corrections: list(fields.corrections),
    possibleEmergency,
    visitPurpose: text(fields.visit_purpose).slice(0, 300),
    inPersonAppointment: choice(fields.in_person_appointment),
  };
}

// Doctor questions the brief could not answer, one per line or as a list.
// Questions can contain commas, so only newlines, semicolons and "?" split them.
function questionList(v) {
  const raw = Array.isArray(v) ? v.map(String)
    : typeof v === 'string' ? v.split(/\n|;|(?<=\?)\s+/) : [];
  const seen = new Set();
  return raw.map((s) => s.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '').slice(0, 300))
    .filter((s) => s && !NONE.test(s) && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))
    .slice(0, 5);
}

// Maps a finished Briefing call to the doctor's open questions for the patient.
function interpretBriefing(execution) {
  const status = execution?.status;
  if (FAILED_STATUSES.has(status)) return { state: 'failed', error: execution.termination_reason || status };
  if (status !== 'completed') return { state: 'pending' };
  if (execution.answered_by_voice_mail || execution.termination_reason === 'voicemail_reached') {
    return { state: 'failed', error: 'voicemail' };
  }
  const fields = extractions(execution.extracted_data);
  return { state: 'complete', questions: questionList(fields.doctor_questions),
    delivered: fields.briefing_delivered === undefined ? null : yes(fields.briefing_delivered),
    doctorRequests: list(fields.doctor_requests).join(', ') || null };
}

// Shared by the post-visit calls: failed, pending or a completed execution's fields.
function finished(execution) {
  const status = execution?.status;
  if (FAILED_STATUSES.has(status)) return { state: 'failed', error: execution.termination_reason || status };
  if (status !== 'completed') return { state: 'pending' };
  if (execution.answered_by_voice_mail || execution.termination_reason === 'voicemail_reached') return { state: 'failed', error: 'voicemail' };
  return { state: 'complete', fields: extractions(execution.extracted_data) };
}

// Doctor Debrief: the instructions the doctor confirmed in the read-back and
// when the patient should be followed up. Unconfirmed reports are not used.
function interpretDebrief(execution) {
  const r = finished(execution);
  if (r.state !== 'complete') return r;
  const f = r.fields;
  const days = Number(/^\s*(\d{1,3})(?:\s+days?)?\s*$/i.exec(String(f.followup_in_days ?? ''))?.[1]);
  return {
    state: 'complete',
    instructions: typeof f.instructions === 'string' && !NONE.test(f.instructions.trim()) ? f.instructions.trim() : '',
    confirmed: yes(f.doctor_confirmed),
    followupInDays: Number.isFinite(days) && days > 0 && days <= 365 ? Math.round(days) : null,
    followupDueAt: typeof f.followup_due_at === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(f.followup_due_at) && Number.isFinite(Date.parse(f.followup_due_at)) ? f.followup_due_at : null,
  };
}

// Patient Follow-up: what the patient said back.
function interpretFollowup(execution) {
  const r = finished(execution);
  if (r.state !== 'complete') return r;
  const f = r.fields;
  return {
    state: 'complete',
    understood: choice(f.understood_instructions),
    warningSigns: yes(f.warning_signs_reported),
    warningDetails: text(f.warning_details).slice(0, 500),
    questions: questionList(f.patient_questions),
  };
}

module.exports = { bolnaClient, interpretIntake, interpretBriefing, interpretDebrief, interpretFollowup, questionList, extractions, E164, AGENT_LANGUAGES };
