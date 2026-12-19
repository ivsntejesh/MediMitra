import { DatabaseSync } from 'node:sqlite'
import { chmodSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(x)
export const patientAllowed = (actor,patientId) => !!actor && id(patientId) &&
  (actor.patients?.includes(patientId) || (actor.syntheticChannels===true && /^(web-[a-z0-9]{10,32}|tg-[a-f0-9]{16})$/.test(patientId)))
const text = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 4000
export class MemoryError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code }
}
const fail = (status, code) => { throw new MemoryError(status, code) }

export function openStore(path) {
  const db = new DatabaseSync(path)
  if(path!==':memory:') chmodSync(path,0o600)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT UNIQUE NOT NULL,
      patient_id TEXT NOT NULL, encounter_id TEXT, kind TEXT NOT NULL,
      source TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL,
      created_at TEXT NOT NULL, supersedes TEXT, request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, UNIQUE(patient_id, author, request_key)
    );
    CREATE INDEX IF NOT EXISTS patient_entries ON entries(patient_id, seq);
  `)
  const unpack = r => ({entryId:r.entry_id, patientId:r.patient_id, encounterId:r.encounter_id,
    kind:r.kind, source:r.source, createdAt:r.created_at, text:r.body, supersedes:r.supersedes})
  function scope(actor, patientId) {
    if (!patientAllowed(actor,patientId)) fail(403,'patient_forbidden')
  }
  function append(actor, input) {
    const {patientId, encounterId = null, text:body, requestKey, kind = 'patient_report', supersedes = null} = input ?? {}
    scope(actor, patientId)
    if (!text(body) || !id(requestKey) || (encounterId !== null && !id(encounterId)) ||
      (supersedes !== null && !id(supersedes))) fail(400,'invalid_input')
    if (kind !== 'patient_report' && kind !== 'doctor_note') fail(400,'invalid_kind')
    if (kind === 'doctor_note' ? actor.role !== 'doctor' : !['telegram','voice','intake'].includes(actor.role))
      fail(403,'write_forbidden')
    if (supersedes && actor.role !== 'doctor' && actor.role !== 'intake') fail(403,'correction_forbidden')
    const fingerprint = createHash('sha256').update(JSON.stringify([patientId,encounterId,kind,body.trim(),supersedes])).digest('hex')
    db.exec('BEGIN IMMEDIATE')
    try {
      const prior = db.prepare('SELECT * FROM entries WHERE patient_id=? AND author=? AND request_key=?').get(patientId,actor.id,requestKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail(409,'idempotency_conflict')
        db.exec('COMMIT'); return unpack(prior)
      }
      if (supersedes) {
        const old = db.prepare('SELECT * FROM entries WHERE patient_id=? AND entry_id=?').get(patientId,supersedes)
        if (!old || old.kind !== kind) fail(404,'entry_missing')
        if (db.prepare('SELECT 1 FROM entries WHERE supersedes=?').get(supersedes)) fail(409,'already_corrected')
      }
      const entryId=randomUUID(), createdAt=new Date().toISOString()
      db.prepare('INSERT INTO entries(entry_id,patient_id,encounter_id,kind,source,author,body,created_at,supersedes,request_key,fingerprint) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(entryId,patientId,encounterId,kind,actor.role,actor.id,body.trim(),createdAt,supersedes,requestKey,fingerprint)
      const row=db.prepare('SELECT * FROM entries WHERE entry_id=?').get(entryId)
      db.exec('COMMIT'); return unpack(row)
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  function context(actor, {patientId, encounterId, limit = 20} = {}) {
    scope(actor,patientId)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (encounterId !== undefined && !id(encounterId))) fail(400,'invalid_input')
    const rows = encounterId === undefined
      ? db.prepare('SELECT * FROM entries e WHERE patient_id=? AND NOT EXISTS (SELECT 1 FROM entries c WHERE c.supersedes=e.entry_id) ORDER BY seq DESC LIMIT ?').all(patientId,limit)
      : db.prepare('SELECT * FROM entries e WHERE patient_id=? AND encounter_id=? AND NOT EXISTS (SELECT 1 FROM entries c WHERE c.supersedes=e.entry_id) ORDER BY seq DESC LIMIT ?').all(patientId,encounterId,limit)
    return {patientId, entries:rows.reverse().map(unpack)}
  }
  // Patient-confirmed intake summaries across the patients this doctor may
  // see, newest first, one per encounter. Booked or not.
  function recentIntakes(actor, {hours = 72, limit = 30} = {}) {
    if (actor?.role !== 'doctor') fail(403,'doctor_required')
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24*30 || !Number.isInteger(limit) || limit < 1 || limit > 100) fail(400,'invalid_input')
    const since = new Date(Date.now() - hours*3600e3).toISOString()
    const rows = db.prepare(`SELECT * FROM entries e WHERE kind='patient_report' AND source='telegram' AND encounter_id IS NOT NULL
      AND body LIKE 'Patient-confirmed summary: %' AND created_at>=? AND NOT EXISTS (SELECT 1 FROM entries c WHERE c.supersedes=e.entry_id)
      ORDER BY seq DESC LIMIT 500`).all(since)
    const seen = new Set(), out = []
    for (const r of rows) {
      const k = r.patient_id + '\n' + r.encounter_id
      if (seen.has(k) || !patientAllowed(actor, r.patient_id)) continue
      seen.add(k)
      out.push({patientId:r.patient_id, intakeId:r.encounter_id, confirmedAt:r.created_at,
        summary:r.body.slice('Patient-confirmed summary: '.length),
        entries:context(actor,{patientId:r.patient_id, encounterId:r.encounter_id, limit:50}).entries})
      if (out.length >= limit) break
    }
    return {intakes:out}
  }
  return {append, context, recentIntakes, close:()=>db.close()}
}
