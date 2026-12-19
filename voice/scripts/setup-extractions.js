'use strict';
// Creates the post-call extractions voice/ reads, on both Bolna agents.
// Safe to rerun: existing categories and extractions with the same name are kept.
//   node --env-file=voice/.env voice/scripts/setup-extractions.js [--dry-run]
const key = process.env.BOLNA_API_KEY;
const dry = process.argv.includes('--dry-run');
const MODEL = 'gpt-4.1-mini';
const yesNo = (yes, no) => [{ value: 'Yes', condition: yes }, { value: 'No', condition: no }];

const plan = [
  {
    agentId: process.env.BOLNA_INTAKE_AGENT_ID,
    category: { name: 'Intake', model: MODEL, skip_voicemail: true },
    dispositions: [
      { name: 'summary', is_subjective: true, subjective_type: 'text',
        question: "In English, write the facts the patient confirmed during the read-back in one to three sentences, including any corrections they made (for example which side). Facts the patient said only: no diagnosis, advice or guesses. If the patient gave no health information, answer with an empty string." },
      { name: 'unknowns', is_subjective: true, subjective_type: 'text',
        question: "In English, list as a comma-separated list the things a doctor would still need that the patient did not say or did not know (for example which medicines were taken, previous injuries). Answer 'none' if nothing important is missing." },
      { name: 'corrections', is_subjective: true, subjective_type: 'text',
        question: "In English, list as a comma-separated list anything the patient corrected when the agent read the facts back. Answer 'none' if nothing was corrected." },
      { name: 'possible emergency', is_objective: true,
        question: 'Did the patient report any danger sign, or did the agent give emergency advice?',
        objective_options: yesNo(
          'The patient reported a possible emergency (such as chest pain, difficulty breathing, fainting, heavy bleeding, stroke signs, seizures, or thoughts of self-harm), or the agent told them to seek emergency help.',
          'No danger signs were reported and no emergency advice was given.') },
      { name: 'emergency reason', is_subjective: true, subjective_type: 'text',
        question: "If the patient reported a possible emergency or the agent gave emergency advice, in English write what the patient said that triggered it, in their own words where possible (for example 'sudden chest pain spreading to the left arm since 10 minutes'). Otherwise answer with an empty string." },
      { name: 'visit purpose', is_subjective: true, subjective_type: 'text',
        question: "In English, in one short sentence, what does the patient want from the doctor (for example advice, a check-up, tests)? Answer with an empty string if they did not say." },
      { name: 'in person appointment', is_objective: true,
        question: 'Does the patient want an in-person appointment with a doctor?',
        objective_options: [
          { value: 'Yes', condition: 'The patient said they want an in-person appointment or visit.' },
          { value: 'No', condition: 'The patient said they do not want an in-person appointment.' },
          { value: 'Not sure', condition: 'The patient was unsure, or the question was not asked or answered.' },
        ] },
    ],
  },
  {
    agentId: process.env.BOLNA_BRIEFING_AGENT_ID,
    category: { name: 'Briefing', model: MODEL, skip_voicemail: true },
    dispositions: [
      { name: 'briefing delivered', is_objective: true,
        question: 'Did the doctor agree and hear the patient briefing?',
        objective_options: yesNo('The doctor agreed and the agent spoke the patient details.',
          'The doctor was busy, could not talk privately, did not answer, or no patient details were shared.') },
      { name: 'doctor requests', is_subjective: true, subjective_type: 'text',
        question: "In English, list as a comma-separated list every question or request the doctor asked the clinic team to follow up on (for example 'ask the patient whether they have diabetes'). Answer 'none' if there were none." },
      // Read by voice/ (GET /briefings/:bookingId) and sent to the patient on Telegram.
      { name: 'doctor questions', is_subjective: true, subjective_type: 'text',
        question: "List every question the doctor asked about the patient that the brief did not answer. Rewrite each in simple English as a short question addressed to the patient, one per line, at most 5 (for example 'Have you injured this knee before?' or 'Which medicines are you taking now, and how often?'). Use only what the doctor asked: never add questions of your own, a diagnosis or advice. Answer 'none' if the doctor asked nothing the brief did not answer." },
    ],
  },
  {
    agentId: process.env.BOLNA_DEBRIEF_AGENT_ID,
    category: { name: 'Debrief', model: MODEL, skip_voicemail: true },
    dispositions: [
      // Read by voice/debrief.js. Only a confirmed read-back reaches the patient.
      { name: 'instructions', is_subjective: true, subjective_type: 'text',
        question: "In English, write the doctor's final instructions for the patient exactly as confirmed in the read-back, grouped as: Diagnosis (as the doctor stated it); Medicines (exact name, dose, how often, how many days, before or after food); Tests; Diet and activity; Avoid; Warning signs; Next follow-up. Include corrections the doctor made. Leave out anything the doctor said not to share with the patient. Use only the doctor's words: never add, interpret or complete an instruction. Answer 'none' if the doctor gave no instructions." },
      { name: 'doctor confirmed', is_objective: true,
        question: 'Did the doctor confirm the read-back of the instructions as correct?',
        objective_options: yesNo('The agent read the instructions back and the doctor confirmed they are correct (after any corrections).',
          'There was no read-back, the doctor did not confirm it, the doctor was busy, or the call ended early.') },
      { name: 'followup in days', is_subjective: true, subjective_type: 'text',
        question: "How many days after this visit did the doctor want the next follow-up or check-in? Answer with a number only (for example 7 for one week). Answer 'none' if the doctor gave no follow-up time." },
    ],
  },
  {
    agentId: process.env.BOLNA_FOLLOWUP_AGENT_ID,
    category: { name: 'Follow-up', model: MODEL, skip_voicemail: true },
    dispositions: [
      // Read by voice/followup-worker.js and saved on the patient's record.
      { name: 'understood instructions', is_objective: true,
        question: "Did the patient say they understood the doctor's instructions?",
        objective_options: [
          { value: 'Yes', condition: 'The patient confirmed they understood the instructions.' },
          { value: 'No', condition: 'The patient said they did not understand, or was confused about the instructions.' },
          { value: 'Not sure', condition: 'It was not clear, or the instructions were not relayed (wrong person, bad time, voicemail).' },
        ] },
      { name: 'warning signs reported', is_objective: true,
        question: 'Did the patient report any warning sign from the instructions or a possible emergency?',
        objective_options: yesNo('The patient reported a listed warning sign or a possible emergency, or the agent told them to seek urgent care.',
          'No warning signs or emergencies were reported.') },
      { name: 'warning details', is_subjective: true, subjective_type: 'text',
        question: "In English, if the patient reported a warning sign or possible emergency, write what they said in their own words. Otherwise answer with an empty string." },
      { name: 'patient questions', is_subjective: true, subjective_type: 'text',
        question: "In English, list every question the patient asked for the doctor or that the instructions did not cover, one per line. Answer 'none' if there were none." },
    ],
  },
];

async function api(method, path, body) {
  const r = await fetch('https://api.bolna.ai' + path, {
    method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(data)}`);
  return data;
}
const listOf = d => (Array.isArray(d) ? d : d?.data || d?.categories || d?.agent_dispositions || d?.dispositions || []);

(async () => {
  for (const { agentId, category, dispositions } of plan) {
    if (!agentId) throw new Error('agent ID missing in voice/.env');
    console.log(`\n== agent ${agentId}`);
    const categories = listOf(await api('GET', `/agent/${agentId}/extraction-categories`));
    let cat = categories.find(c => c.name === category.name);
    if (cat) console.log(`category "${category.name}" exists (${cat.id})`);
    else if (dry) console.log(`would create category "${category.name}"`);
    else { cat = { id: (await api('POST', `/agent/${agentId}/extraction-categories`, category)).id }; console.log(`created category "${category.name}" (${cat.id})`); }

    const existing = listOf(await api('GET', `/dispositions/?agent_id=${agentId}`));
    for (const d of dispositions) {
      const found = existing.find(x => x.name === d.name);
      if (found) { console.log(`  "${d.name}" exists (${found.id})`); continue; }
      if (dry) { console.log(`  would create "${d.name}"`); continue; }
      const body = { agent_id: agentId, ...d, ...(cat?.id ? { category_id: cat.id } : { category: category.name }) };
      const res = await api('POST', '/dispositions/', body);
      console.log(`  created "${d.name}" (${res.id})`);
    }
    if (!dry) {
      const after = listOf(await api('GET', `/dispositions/?agent_id=${agentId}`));
      console.log('  now on agent:', after.map(x => `${x.name} [${x.category}]`).join(', '));
    }
  }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
