'use strict';
// Patient record helpers for the Telegram bot: shared memory notes, voice-note
// transcription (Sarvam speech-to-text) and per-patient file storage.
// Files stay on this machine under web/uploads/ (git-ignored); memory gets a
// short note so the doctor sees that a file exists.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SARVAM_BASE = process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai';
const STT_MODEL = process.env.SARVAM_STT_MODEL || 'saaras:v4';
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_TYPES = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/;

// Memory client (ESM in memory/) loaded on first use; null when not configured.
let base;
function memory() {
  if (base === undefined) {
    base = process.env.MEMORY_URL && process.env.MEMORY_TOKEN
      ? import('../memory/client.js').then((m) => m.memoryClient({ patientId: 'demo-patient' })).catch(() => null)
      : Promise.resolve(null);
  }
  return base;
}

const key = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);

// Appends a patient report to the shared record. Never throws.
async function saveNote(patientId, encounterId, text, requestKey) {
  try {
    const m = await memory();
    if (!m) return false;
    await m.forPatient(patientId).update(encounterId || null, String(text).slice(0, 3900), 'tg-' + key(requestKey));
    return true;
  } catch (e) {
    console.log(`[memory] could not save note (${e.message})`);
    return false;
  }
}

async function transcribe(buffer, mime) {
  const apiKey = process.env.SARVAM_API_KEY;
  if (!apiKey) throw new Error('no_key');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime || 'audio/ogg' }), 'voice.ogg');
  form.append('model', STT_MODEL);
  form.append('mode', 'transcribe');
  const t0 = Date.now();
  const res = await fetch(`${SARVAM_BASE}/speech-to-text`, {
    method: 'POST', headers: { 'api-subscription-key': apiKey }, body: form, signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('stt_http_' + res.status);
  const data = await res.json();
  console.log(`[stt] ${Date.now() - t0}ms lang=${data.language_code || '?'}`);
  return { text: String(data.transcript || '').trim().slice(0, 1000), language: data.language_code || null };
}

// Reads the patient's shared record (reports, call summaries, doctor notes). Null when unavailable.
async function readRecord(patientId) {
  try {
    const m = await memory();
    if (!m) return null;
    const ctx = await m.forPatient(patientId).context();
    return Array.isArray(ctx.entries) ? ctx.entries : [];
  } catch (e) {
    console.log(`[memory] could not read record (${e.message})`);
    return null;
  }
}

const safeName = (n) => String(n || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file';

// Stores a file for one patient. Returns { name, bytes } or throws.
function storeFile(patientId, name, buffer) {
  if (!/^[a-z]{2,4}-[a-z0-9]{8,32}$/.test(patientId)) throw new Error('bad_patient');
  const dir = path.join(UPLOAD_DIR, patientId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = `${new Date().toISOString().replace(/[:.]/g, '-')}-${safeName(name)}`;
  fs.writeFileSync(path.join(dir, file), buffer, { mode: 0o600 });
  return { name: file, bytes: buffer.length };
}

module.exports = { readRecord, saveNote, transcribe, storeFile, safeName, MAX_FILE_BYTES, FILE_TYPES, UPLOAD_DIR };
