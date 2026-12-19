const { spawn } = require('node:child_process');
const path = require('node:path');

const webPort = process.env.WEB_PORT || '3000';
const voicePort = process.env.VOICE_PORT || '3001';
const clinicPort = process.env.CLINIC_PORT || '3002';
const shared = {
  ...process.env,
  FIXTURES: 'none',
  VOICE_URL: `http://127.0.0.1:${voicePort}`,
  CLINIC_URL: `http://127.0.0.1:${clinicPort}`,
};
const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}
for (const [folder, args, env] of [
  ['voice', ['--env-file-if-exists=.env', 'server.js'], { PORT: voicePort }],
  ['clinic', ['--env-file-if-exists=.env', 'server.js'], { CLINIC_PORT: clinicPort }],
  ['web', ['server.js'], { PORT: webPort }],
]) {
  const child = spawn(process.execPath, args, {
    cwd: path.join(__dirname, folder), env: { ...shared, ...env }, stdio: 'inherit',
  });
  children.push(child);
  child.on('error', () => stop(1));
  child.on('exit', code => { if (!stopping) stop(code || 1); });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
console.log(`Patient http://127.0.0.1:${webPort} | Doctor http://127.0.0.1:${clinicPort}/doctor`);
