const { spawn } = require('node:child_process');
const path = require('node:path');
const webPort = process.env.WEB_PORT || '3000';
const voicePort = process.env.VOICE_PORT || '3001';
const clinicPort = process.env.CLINIC_PORT || '3002';
const memoryPort = process.env.MEMORY_PORT || '3003';
const fs = require('node:fs');
const voicePath = path.join(__dirname, 'voice/.env');
const config = fs.existsSync(voicePath) ? require('node:util').parseEnv(fs.readFileSync(voicePath,'utf8')) : {};
const mode = (process.env.VOICE_MODE || config.VOICE_MODE) === 'live' ? 'live' : 'mock';
// Patient check-ins after the visit are on by default. Live calls also need
// the Follow-up agent, so without it only the Telegram text check-in runs.
const followupAgent = process.env.BOLNA_FOLLOWUP_AGENT_ID || config.BOLNA_FOLLOWUP_AGENT_ID;
const followups = process.env.FOLLOWUPS_ENABLED || config.FOLLOWUPS_ENABLED || (mode==='mock' || followupAgent ? '1' : '0');
if (mode==='live' && !(process.env.BOLNA_DEBRIEF_AGENT_ID || config.BOLNA_DEBRIEF_AGENT_ID))
  console.warn('[doctor] Post-visit calls unavailable. Set BOLNA_DEBRIEF_AGENT_ID in voice/.env.');
const shared = {
  ...process.env, FIXTURES: 'none', VOICE_MODE:mode, FOLLOWUPS_ENABLED:followups,
  DOCTOR_CALL_SECRET: process.env.DOCTOR_CALL_SECRET || require('node:crypto').randomUUID(),
  VOICE_URL: `http://127.0.0.1:${voicePort}`,
  CLINIC_URL: `http://127.0.0.1:${clinicPort}`,
  MEMORY_URL: `http://127.0.0.1:${memoryPort}`,
  MEMORY_PATIENT_ID: 'demo-patient',
};
const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}
function start(folder,args,env) {
  const child=spawn(process.execPath,args,{
    cwd:path.join(__dirname,folder),env:{...shared,...env},stdio:'inherit',
  });
  children.push(child);
  child.on('error',()=>stop(1));
  child.on('exit',code=>{if(!stopping)stop(code||1)});
}
process.on('SIGINT',()=>stop());
process.on('SIGTERM',()=>stop());
(async()=>{
  start('memory',['server.js'],{MEMORY_DB:process.env.MEMORY_DB || (mode==='mock'?'memory.mock.sqlite':'memory.sqlite'),DEMO_MEMORY:'1',MEMORY_CREDENTIALS_FILE:'',MEMORY_PORT:memoryPort});
  let ready=false;
  for(let i=0;i<50 && !stopping;i++){
    try { const r=await fetch(shared.MEMORY_URL+'/health',{signal:AbortSignal.timeout(300)}); if(r.ok){ready=true;break} } catch {}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!ready || stopping){stop(1);return}
  start('voice',['--env-file-if-exists=.env','server.js'],{PORT:voicePort,MEMORY_TOKEN:'demo-voice-token',VOICE_TOOLS_SECRET:'demo-voice-tools-secret',ALLOW_DEMO_PATIENT_FALLBACK:'1',
    DOCTOR_MEMORY_TOKEN:'demo-doctor-token',
    DEBRIEF_STATE_FILE:process.env.DEBRIEF_STATE_FILE||(mode==='live' && config.DEBRIEF_STATE_FILE)||'.debriefs.'+mode+'.json',
    BRIEFING_STATE_FILE:process.env.BRIEFING_STATE_FILE||(mode==='live' && config.BRIEFING_STATE_FILE)||'.briefings.'+mode+'.json'});
  start('clinic',['--env-file-if-exists=.env','server.js'],{CLINIC_PORT:clinicPort,MEMORY_TOKEN:'demo-intake-token',
    DOCTOR_MEMORY_TOKEN:'demo-doctor-token',CLINIC_VISITS_FILE:process.env.CLINIC_VISITS_FILE||'.visits.'+mode+'.json'});
  start('web',['server.js'],{PORT:webPort,MEMORY_TOKEN:'demo-telegram-token',VOICE_TOOLS_SECRET:'demo-voice-tools-secret'}); // bot writes confirmed summaries and file notes
  console.log('[doctor] '+mode+' mode. Record a finished visit with node doctor-call.js <booking-id>');
  console.log(`Patient http://127.0.0.1:${webPort} | Doctor http://127.0.0.1:${clinicPort}/doctor | Memory MCP ${shared.MEMORY_URL}/mcp`);
})();
