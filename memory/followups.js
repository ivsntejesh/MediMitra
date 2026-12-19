import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { patientAllowed, MemoryError } from './store.js'

const languages = ['en','ta','te','hi','kn']
const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)
const fail = (status, code) => { throw new MemoryError(status, code) }

export function createFollowups(path) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS patient_preferences (
      patient_id TEXT PRIMARY KEY, language TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS followup_jobs (
      id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, encounter_id TEXT NOT NULL,
      instructions TEXT NOT NULL, due_at TEXT NOT NULL, language TEXT NOT NULL,
      status TEXT NOT NULL, UNIQUE(patient_id, encounter_id)
    );`)
  function scope(actor, patientId) {
    if (!patientAllowed(actor,patientId)) fail(403,'patient_forbidden')
  }
  function languageFor(patientId) { return db.prepare('SELECT language FROM patient_preferences WHERE patient_id=?').get(patientId)?.language }
  function preference(actor,{patientId,language}) {
    scope(actor,patientId)
    if (!['voice','telegram','intake'].includes(actor.role)) fail(403,'write_forbidden')
    if (!languages.includes(language)) fail(400,'invalid_language')
    db.prepare('INSERT INTO patient_preferences VALUES (?,?) ON CONFLICT(patient_id) DO UPDATE SET language=excluded.language')
      .run(patientId,language)
    return {patientId,language}
  }
  function create(actor,{patientId,encounterId,instructions,dueAt,language}) {
    scope(actor,patientId)
    if (actor.role !== 'doctor') fail(403,'doctor_required')
    language=languageFor(patientId) || language
    if (!validId(encounterId) || typeof instructions !== 'string' || !instructions.trim() ||
      instructions.length > 4000 || !languages.includes(language) ||
      typeof dueAt !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(dueAt) ||
      !Number.isFinite(Date.parse(dueAt)) || Date.parse(dueAt) <= Date.now()) fail(400,'invalid_followup')
    const due = new Date(dueAt).toISOString()
    const prior = db.prepare('SELECT * FROM followup_jobs WHERE patient_id=? AND encounter_id=?').get(patientId,encounterId)
    if (prior) {
      if (prior.instructions !== instructions.trim() || prior.due_at !== due || prior.language !== language)
        fail(409,'followup_conflict')
      return view(prior)
    }
    const id = randomUUID()
    db.prepare('INSERT INTO followup_jobs VALUES (?,?,?,?,?,?,?)')
      .run(id,patientId,encounterId,instructions.trim(),due,language,'pending')
    return view(db.prepare('SELECT * FROM followup_jobs WHERE id=?').get(id))
  }
  function view(row) {
    return {id:row.id,patientId:row.patient_id,encounterId:row.encounter_id,
      instructions:row.instructions,dueAt:row.due_at,language:row.language,status:row.status}
  }
  function due(actor) {
    if (actor.role !== 'voice') fail(403,'voice_required')
    return db.prepare("SELECT * FROM followup_jobs WHERE status='pending' AND due_at<=? ORDER BY due_at")
      .all(new Date().toISOString()).filter(row=>patientAllowed(actor,row.patient_id)).map(view)
  }
  function transition(actor,{id,status}) {
    if (actor.role !== 'voice' || !validId(id)) fail(403,'voice_required')
    const row=db.prepare('SELECT * FROM followup_jobs WHERE id=?').get(id)
    if (!row) fail(404,'followup_missing')
    scope(actor,row.patient_id)
    const previous = {dispatching:'pending',queued:'dispatching',failed:'dispatching',unknown:'dispatching'}[status]
    if (!previous || row.status !== previous) fail(409,'followup_state_conflict')
    const result=db.prepare('UPDATE followup_jobs SET status=? WHERE id=? AND status=?').run(status,id,previous)
    if (!result.changes) fail(409,'followup_state_conflict')
    return {id,status}
  }
  return {preference,languageFor,create,due,transition,close:()=>db.close()}
}
