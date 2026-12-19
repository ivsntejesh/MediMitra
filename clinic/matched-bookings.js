import { DatabaseSync } from 'node:sqlite'
import { chmodSync } from 'node:fs'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { patientAllowed } from '../memory/store.js'
import { doctors, createDoctorMatcher } from './doctor-matching.js'

const validId=x=>typeof x==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(x)
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}

// Clinic-owned synthetic calendar and reservation store. All slot claims and
// idempotency checks run in one SQLite transaction.
export function createMatchedBookings(path,{now=Date.now}={}) {
  const db=new DatabaseSync(path)
  if(path!==':memory:') chmodSync(path,0o600)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS match_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS match_slots (slot_id TEXT PRIMARY KEY,doctor_id TEXT NOT NULL,starts_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS match_bookings (
      booking_id TEXT PRIMARY KEY,slot_id TEXT UNIQUE NOT NULL,doctor_id TEXT NOT NULL,
      patient_id TEXT NOT NULL,intake_id TEXT NOT NULL,actor_id TEXT NOT NULL,
      request_key TEXT NOT NULL,fingerprint TEXT NOT NULL,created_at TEXT NOT NULL,
      UNIQUE(actor_id,request_key)
    );`)
  db.prepare('INSERT OR IGNORE INTO match_settings VALUES (?,?)').run('signing-key',randomBytes(32).toString('hex'))
  const secret=db.prepare('SELECT value FROM match_settings WHERE key=?').get('signing-key').value
  if(!db.prepare('SELECT 1 FROM match_settings WHERE key=?').get('seeded')){
    db.exec('BEGIN IMMEDIATE')
    try {
      const insert=db.prepare('INSERT OR IGNORE INTO match_slots VALUES (?,?,?)')
      const hour=Math.ceil(now()/3600000)*3600000
      doctors.forEach((d,i)=>[1,2,3].forEach(day=>insert.run(d.id+'-s'+day,d.id,new Date(hour+(day*24+i)*3600000).toISOString())))
      db.prepare('INSERT OR IGNORE INTO match_settings VALUES (?,?)').run('seeded','1')
      db.exec('COMMIT')
    } catch(e){db.exec('ROLLBACK');throw e}
  }
  const slotView=s=>({slotId:s.slot_id,startsAt:s.starts_at})
  function calendar(ids) {
    const result={}
    const query=db.prepare(`SELECT s.* FROM match_slots s LEFT JOIN match_bookings b ON b.slot_id=s.slot_id
      WHERE s.doctor_id=? AND b.booking_id IS NULL ORDER BY s.starts_at`)
    for(const id of ids) result[id]=query.all(id).filter(s=>Date.parse(s.starts_at)>now()).map(slotView)
    return result
  }
  const matcher=createDoctorMatcher({now,secret,calendar})
  function view(b) {
    return {status:'confirmed',bookingId:b.booking_id,patientId:b.patient_id,intakeId:b.intake_id,
      doctorId:b.doctor_id,doctorName:doctors.find(d=>d.id===b.doctor_id)?.name,
      slotId:b.slot_id,startsAt:b.starts_at,timezone:'Asia/Kolkata',mode:'mock'}
  }
  function book(actor,input) {
    if(!['voice','intake'].includes(actor.role)) fail(403,'booking_forbidden')
    if(!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(k=>!['patientId','intakeId','doctorId','slotId','shortlistToken','requestKey','confirmed'].includes(k))) fail(400,'invalid_booking')
    const {patientId,intakeId,doctorId,slotId,shortlistToken,requestKey,confirmed}=input
    if(!validId(patientId) || !validId(intakeId) || !validId(doctorId) || !validId(slotId) ||
      !validId(requestKey) || typeof shortlistToken!=='string' || shortlistToken.length>2000 || confirmed!==true)
      fail(400,'confirmation_and_valid_fields_required')
    if(!patientAllowed(actor,patientId)) fail(403,'patient_forbidden')
    const fingerprint=createHash('sha256').update(JSON.stringify([patientId,intakeId,doctorId,slotId,shortlistToken,confirmed])).digest('hex')
    db.exec('BEGIN IMMEDIATE')
    try {
      const prior=db.prepare('SELECT b.*,s.starts_at FROM match_bookings b JOIN match_slots s USING(slot_id) WHERE actor_id=? AND request_key=?').get(actor.id,requestKey)
      if(prior){
        if(prior.fingerprint!==fingerprint) fail(409,'idempotency_conflict')
        db.exec('COMMIT');return view(prior)
      }
      const ids=matcher.shortlist(shortlistToken,actor.id)
      if(!ids.includes(doctorId)) fail(403,'doctor_not_shortlisted')
      const slot=db.prepare('SELECT * FROM match_slots WHERE slot_id=? AND doctor_id=?').get(slotId,doctorId)
      if(!slot || Date.parse(slot.starts_at)<=now()) fail(409,'slot_unavailable')
      if(db.prepare('SELECT 1 FROM match_bookings WHERE slot_id=?').get(slotId)) fail(409,'slot_unavailable')
      const existing=db.prepare('SELECT 1 FROM match_bookings WHERE patient_id=? AND intake_id=?').get(patientId,intakeId)
      if(existing) fail(409,'intake_already_booked')
      const bookingId=randomUUID()
      db.prepare('INSERT INTO match_bookings VALUES (?,?,?,?,?,?,?,?,?)')
        .run(bookingId,slotId,doctorId,patientId,intakeId,actor.id,requestKey,fingerprint,new Date(now()).toISOString())
      const row=db.prepare('SELECT b.*,s.starts_at FROM match_bookings b JOIN match_slots s USING(slot_id) WHERE booking_id=?').get(bookingId)
      db.exec('COMMIT');return view(row)
    } catch(e){db.exec('ROLLBACK');throw e}
  }
  function list(actor,patientId) {
    if(actor.role!=='doctor') fail(403,'doctor_required')
    if(patientId==null) return db.prepare('SELECT b.*,s.starts_at FROM match_bookings b JOIN match_slots s USING(slot_id) ORDER BY s.starts_at')
      .all().filter(b=>patientAllowed(actor,b.patient_id)).map(view)
    if(!validId(patientId) || !patientAllowed(actor,patientId)) fail(403,'patient_forbidden')
    return db.prepare('SELECT b.*,s.starts_at FROM match_bookings b JOIN match_slots s USING(slot_id) WHERE patient_id=? ORDER BY s.starts_at')
      .all(patientId).map(view)
  }
  function findForDoctor(actor,bookingId) {
    if(actor.role!=='doctor' || !validId(bookingId)) fail(403,'doctor_required')
    const row=db.prepare('SELECT b.*,s.starts_at FROM match_bookings b JOIN match_slots s USING(slot_id) WHERE booking_id=?').get(bookingId)
    if(!row || !patientAllowed(actor,row.patient_id)) fail(404,'booking_missing')
    return view(row)
  }
  return {matcher,book,list,findForDoctor,close:()=>db.close()}
}
