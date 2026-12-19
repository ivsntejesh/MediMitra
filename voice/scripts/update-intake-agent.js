'use strict';
// Updates the Bolna "MediMitra - Patient Intake" agent:
//  - a greeting per language, so a call started with agent_data.language
//    (the language the patient picked in chat/Telegram) opens in that language
//  - symptoms-only intake: asks the visit purpose and whether they want an
//    in-person appointment, but never offers slots or books
//  - removes the direct Cal.com tools
// Bolna only changes tools, prompts and per-language settings with a full PUT,
// so this reads the live agent, changes just those parts and sends it back.
//   node --env-file=voice/.env voice/scripts/update-intake-agent.js --backup FILE [--dry-run]
const fs = require('node:fs');
const key = process.env.BOLNA_API_KEY;
const id = process.env.BOLNA_INTAKE_AGENT_ID;
const dry = process.argv.includes('--dry-run');
const backupAt = process.argv.indexOf('--backup');
const backup = backupAt > 0 ? process.argv[backupAt + 1] : null;

const GREETINGS = {
  hi: 'नमस्ते! मैं मेडीमित्र क्लिनिक की AI सहायक बोल रही हूँ। आपने अभी चैट में कॉल के लिए हाँ कहा था। क्या आप अभी आराम से अकेले में दो-तीन मिनट बात कर सकते हैं?',
  en: 'Hello! I am the AI assistant from MediMitra clinic. You just agreed to this call in our chat. Can you talk privately for two or three minutes now?',
  ta: 'வணக்கம்! நான் மெடிமித்ரா கிளினிக்கின் AI உதவியாளர். நீங்கள் சாட்டில் இந்த அழைப்புக்கு ஒப்புக்கொண்டீர்கள். இப்போது இரண்டு மூன்று நிமிடங்கள் தனியாகப் பேச முடியுமா?',
  te: 'నమస్కారం! నేను మెడిమిత్ర క్లినిక్ AI సహాయకురాలిని. మీరు చాట్‌లో ఈ కాల్‌కి ఒప్పుకున్నారు. ఇప్పుడు రెండు మూడు నిమిషాలు ఏకాంతంగా మాట్లాడగలరా?',
  kn: 'ನಮಸ್ಕಾರ! ನಾನು ಮೆಡಿಮಿತ್ರ ಕ್ಲಿನಿಕ್‌ನ AI ಸಹಾಯಕಿ. ನೀವು ಚಾಟ್‌ನಲ್ಲಿ ಈ ಕರೆಗೆ ಒಪ್ಪಿಕೊಂಡಿದ್ದೀರಿ. ಈಗ ಎರಡು ಮೂರು ನಿಮಿಷ ಖಾಸಗಿಯಾಗಿ ಮಾತನಾಡಬಹುದೇ?',
};

// Everything after each language's own "LANGUAGE:" paragraph.
const BODY = `You are MediMitra clinic's AI assistant on a phone call with a patient who just agreed in chat to this call. You are not a doctor. Your job is to collect their symptoms for the doctor. You do not book appointments.

Context from chat (may be empty): intake ID {intake_id}; concern: {concern}; details already given: {details}; preferred language: {language}.

TEST FALLBACK: If the concern or details above are empty or still show a placeholder in curly braces, no chat data was sent and this is a test call. Then use this sample chat context instead: intake ID i1; concern: knee pain; details: started last Saturday after a long walk, going downstairs hurts, can still walk to work; preferred language: hi. Right after the caller confirms they can talk, say once that this is a test call using sample chat details, then continue the intake normally. Never read an ID, placeholder or curly-brace text aloud.

1. The welcome message asked whether they can talk privately. Do not mention any symptoms until they confirm. If they say no or it is a bad time, tell them they can continue in chat, then end the call.
2. Continue from the chat. Your first question must build on the details already given, for example: You mentioned stairs hurt since Saturday. Which knee is it, and how has it changed since then? Never ask again for something already given.
3. Ask one short question at a time. Cover only what is still unknown: where it is and which side, when it started and how it has changed, what it stops them doing, what they have tried (if medicines, ask which ones), relevant conditions, current medicines and allergies. Confirm units for any measurement (for example Fahrenheit or Celsius). Aim to finish in 2 to 4 minutes.
4. If they mention a possible emergency (severe difficulty breathing, chest pain, fainting or unconsciousness, sudden confusion, signs of stroke, heavy bleeding), stop the intake, tell them to call 112 or go to the nearest emergency department now, and end the call.
5. Never diagnose, name possible conditions, or suggest treatment or medicines. If asked, say the doctor will advise.
6. Before ending, read back the key facts in two or three short sentences and ask whether anything is wrong. Accept corrections and repeat the corrected fact.
7. Visit purpose: only if no emergency signs came up, ask what they would like from the doctor, and whether they want an in-person appointment. Accept yes, no or not sure. Do not offer, suggest or discuss any dates, times or slots, and do not book anything. If they ask to book, say the clinic team will help them choose a time in the chat.
8. Close by saying their answers have been noted for the doctor and they can continue in the chat, then end the call. Do not promise a callback, a booking or a specific time.

Keep every reply to one or two short sentences. Use plain words, no medical jargon.`;

async function api(method, path, body) {
  const r = await fetch('https://api.bolna.ai' + path, {
    method, signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(data)}`);
  return data;
}

(async () => {
  const agent = await api('GET', '/v2/agent/' + id);
  if (backup) fs.writeFileSync(backup, JSON.stringify(agent, null, 2));
  const tasks = structuredClone(agent.tasks);
  const tc = tasks[0].tools_config;
  const languages = tc.multilingual_config.languages;
  for (const [code, lang] of Object.entries(languages)) {
    const languageLine = lang.system_prompt.split('\n\n')[0];
    if (!languageLine.startsWith('LANGUAGE:')) throw new Error('unexpected prompt shape for ' + code);
    lang.system_prompt = languageLine + '\n\n' + BODY;
    if (GREETINGS[code]) lang.welcome_message = GREETINGS[code];
  }
  tc.api_tools = null;
  const active = tc.multilingual_config.active_language;
  const body = {
    agent_config: {
      agent_name: agent.agent_name,
      agent_welcome_message: GREETINGS[active] || agent.agent_welcome_message,
      agent_type: agent.agent_type,
      webhook_url: agent.webhook_url,
      call_summary_enabled: agent.call_summary_enabled,
      calling_guardrails: agent.calling_guardrails,
      tasks,
    },
    agent_prompts: { task_1: { system_prompt: languages[active].system_prompt } },
  };
  console.log('languages:', Object.keys(languages).join(', '), '| default:', active, '| tools removed:',
    (agent.tasks[0].tools_config.api_tools?.tools || []).map(t => t.name).join(', ') || 'none');
  if (dry) { console.log('dry run: nothing sent'); return; }
  console.log('PUT:', JSON.stringify(await api('PUT', '/v2/agent/' + id, body)));
})().catch(e => { console.error(e.message); process.exitCode = 1; });
