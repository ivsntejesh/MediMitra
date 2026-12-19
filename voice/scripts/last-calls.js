'use strict';
// Prints the latest Bolna executions for the Intake and Briefing agents:
// status, why it ended, duration, extracted data and the transcript.
//   node --env-file=voice/.env voice/scripts/last-calls.js [count]
const count = Number(process.argv[2] || 1);
const key = process.env.BOLNA_API_KEY;
const agents = { intake: process.env.BOLNA_INTAKE_AGENT_ID, briefing: process.env.BOLNA_BRIEFING_AGENT_ID };

async function get(path) {
  const r = await fetch('https://api.bolna.ai' + path, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15000) });
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

(async () => {
  for (const [name, id] of Object.entries(agents)) {
    let list;
    for (const p of [`/v2/agent/${id}/executions?page_size=${count}&page_number=1`, `/agent/${id}/executions`]) {
      const r = await get(p);
      if (r.status === 200) { list = Array.isArray(r.body) ? r.body : r.body?.data; break; }
    }
    console.log(`\n===== ${name} agent =====`);
    if (!list?.length) { console.log('no executions found'); continue; }
    list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    for (const e of list.slice(0, count)) {
      const t = e.telephony_data || {};
      console.log(`id ${e.id}  created ${e.created_at}`);
      console.log(`status ${e.status}  termination ${e.termination_reason}  duration ${e.conversation_duration}s  voicemail ${e.answered_by_voice_mail}  hangup_by ${t.hangup_by}  hangup_reason ${t.hangup_reason}`);
      if (e.error_message) console.log('error', e.error_message);
      console.log('user_data', JSON.stringify(e.context_details?.recipient_data ?? e.user_data ?? null));
      console.log('extracted_data', JSON.stringify(e.extracted_data));
      console.log('summary', e.summary);
      console.log('--- transcript ---\n' + (e.transcript || '(none)'));
    }
  }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
