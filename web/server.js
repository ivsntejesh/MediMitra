'use strict';
// MediMitra web (role A): serves the patient chat and proxies
//   /voice/*  -> B (voice/, default http://127.0.0.1:3001)
//   /clinic/* -> C (clinic/, default http://127.0.0.1:3002)
// stripping the prefix. With FIXTURES on, A answers for B and/or C itself
// using the frozen contract v1 so the browser flow works before merge.

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');

if (process.env.MEDIMITRA_NO_DOTENV !== '1') loadDotEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const FIXTURES = (process.env.FIXTURES || 'all').toLowerCase();
const VOICE_URL = process.env.VOICE_URL || 'http://127.0.0.1:3001';
const CLINIC_URL = process.env.CLINIC_URL || 'http://127.0.0.1:3002';

const fakeVoice = FIXTURES === 'all' || FIXTURES === 'voice';
const fakeClinic = FIXTURES === 'all' || FIXTURES === 'clinic';

const app = express();
app.disable('x-powered-by');

// Request log: method, path, status, intakeId when we can see it.
app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    const url = req.originalUrl;
    if (url.startsWith('/voice') || url.startsWith('/clinic') || url === '/health') {
      const id = req.intakeId || (url.match(/\/intakes\/([^/?]+)/) || [])[1] || '';
      console.log(`[web] ${req.method} ${req.originalUrl} -> ${res.statusCode} ${Date.now() - started}ms${id ? ' intakeId=' + id : ''}`);
    }
  });
  next();
});

app.get('/health', (req, res) => res.json({ ok: true }));
const ai = require('./ai');
app.get('/config', (req, res) => res.json({ fixtures: { voice: fakeVoice, clinic: fakeClinic }, ai: ai.enabled() }));
app.use('/ai', ai());

if (fakeVoice) {
  app.use('/voice', require('./fixtures/voice')());
} else {
  app.use('/voice', proxyTo(VOICE_URL, 'voice'));
}
if (fakeClinic) {
  app.use('/clinic', require('./fixtures/clinic')());
} else {
  app.use('/clinic', proxyTo(CLINIC_URL, 'clinic'));
}

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, '127.0.0.1', () => {
  const bot = require('./telegram').start({ port: PORT, aiEnabled: ai.enabled });
  console.log(`[web] telegram bot: ${bot ? 'on (long polling)' : 'off (no TELEGRAM_BOT_TOKEN)'}`);
  console.log(`[web] MediMitra chat on http://localhost:${PORT}`);
  console.log(`[web] ai follow-ups: ${ai.enabled() ? 'on (Sarvam ' + (process.env.SARVAM_MODEL || 'sarvam-105b') + ')' : 'off (no SARVAM_API_KEY, scripted questions)'}`);
  console.log(`[web] voice: ${fakeVoice ? 'FIXTURE (local)' : VOICE_URL}  clinic: ${fakeClinic ? 'FIXTURE (local)' : CLINIC_URL}`);
});

// Minimal streaming reverse proxy. Express strips the mount prefix, so
// req.url is already the service-local path (e.g. /intakes/i1).
function proxyTo(base, name) {
  const target = new URL(base);
  return (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (body.length) {
        try { req.intakeId = JSON.parse(body.toString('utf8')).intakeId; } catch (_) { /* not JSON */ }
      }
      const headers = { ...req.headers, host: target.host };
      delete headers['content-length'];
      if (body.length) headers['content-length'] = body.length;
      const upstream = http.request({
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
        timeout: 15000,
      }, (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      });
      upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
      upstream.on('error', (err) => {
        console.error(`[web] ${name} unreachable at ${base}: ${err.code || err.message}`);
        if (!res.headersSent) res.status(503).json({ error: `${name}_unavailable` });
        else res.end();
      });
      upstream.end(body);
    });
  };
}

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    const value = m[2].replace(/^['"]|['"]$/g, '');
    // Secrets in web/.env win over machine-wide env vars (e.g. an old Windows
    // SARVAM_API_KEY); other settings keep env-first so start-demo.js can set them.
    const secret = /^(SARVAM_|TELEGRAM_)/.test(m[1]) && value !== '';
    if (secret || process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
