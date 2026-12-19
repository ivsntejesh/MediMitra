const { spawn } = require('node:child_process');
const path = require('node:path');
const webPort = process.env.WEB_PORT || '3000';
const voicePort = process.env.VOICE_PORT || '3001';
const clinicPort = process.env.CLINIC_PORT || '3002';
const memoryPort = process.env.MEMORY_PORT || '3003';
const shared = {
  ...process.env, FIXTURES: 'none',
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
  start('memory',['server.js'],{DEMO_MEMORY:'1',MEMORY_CREDENTIALS_FILE:'',MEMORY_PORT:memoryPort});
  let ready=false;
  for(let i=0;i<50 && !stopping;i++){
    try { const r=await fetch(shared.MEMORY_URL+'/health',{signal:AbortSignal.timeout(300)}); if(r.ok){ready=true;break} } catch {}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!ready || stopping){stop(1);return}
  start('voice',['--env-file-if-exists=.env','server.js'],{PORT:voicePort,MEMORY_TOKEN:'demo-voice-token',VOICE_TOOLS_SECRET:'demo-voice-tools-secret',ALLOW_DEMO_PATIENT_FALLBACK:'1',
    DOCTOR_MEMORY_TOKEN:'demo-doctor-token',FOLLOWUPS_ENABLED:process.env.FOLLOWUPS_ENABLED||'1'});
  start('clinic',['--env-file-if-exists=.env','server.js'],{CLINIC_PORT:clinicPort,MEMORY_TOKEN:'demo-intake-token'});
  start('web',['server.js'],{PORT:webPort,MEMORY_TOKEN:'demo-telegram-token',VOICE_TOOLS_SECRET:'demo-voice-tools-secret'}); // bot writes confirmed summaries and file notes
  console.log(`Patient http://127.0.0.1:${webPort} | Doctor http://127.0.0.1:${clinicPort}/doctor | Memory MCP ${shared.MEMORY_URL}/mcp`);
})();
