import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createMatchedBookings} from './matched-bookings.js'

const voice={id:'voice',role:'voice',patients:['p1','p2']}
const doctor={id:'doc',role:'doctor',patients:['p1']}
test('confirmation, scoped reservations, retries, conflicts and persistent calendar',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'matched-bookings-')),path=join(dir,'db.sqlite')
  let now=Date.parse('2030-01-01T00:00:00Z'), db=createMatchedBookings(path,{now:()=>now})
  try {
    const match=db.matcher.match(voice.id,{concern:'Knee pain',language:'en',maxFeeInr:950})
    const availability=await db.matcher.availability(voice.id,{shortlistToken:match.shortlistToken})
    const selected=availability.doctors[0], slot=selected.slots[0]
    const input={patientId:'p1',intakeId:'visit1',doctorId:selected.doctorId,slotId:slot.slotId,
      shortlistToken:match.shortlistToken,requestKey:'req1',confirmed:true}
    assert.throws(()=>db.book(voice,{...input,confirmed:false}),e=>e.status===400)
    assert.throws(()=>db.book(voice,{...input,patientId:'other'}),e=>e.status===403)
    assert.throws(()=>db.book(voice,{...input,doctorId:'dr-skin-1'}),e=>e.status===403)
    const booked=db.book(voice,input)
    assert.equal(booked.status,'confirmed')
    assert.equal(db.book(voice,input).bookingId,booked.bookingId)
    assert.throws(()=>db.book(voice,{...input,intakeId:'other'}),e=>e.code==='idempotency_conflict')
    assert.throws(()=>db.book(voice,{...input,intakeId:'other',requestKey:'req2'}),e=>e.code==='slot_unavailable')
    assert.equal(db.list(doctor)[0].bookingId,booked.bookingId)
    assert.deepEqual(db.list({...doctor,patients:['p2']}),[])
    assert.throws(()=>db.list(voice) ,e=>e.status===403)
    assert.throws(()=>db.list(voice,'p1'),e=>e.status===403)
    assert.throws(()=>db.list(doctor,'p2'),e=>e.status===403)
    const updated=await db.matcher.availability(voice.id,{shortlistToken:match.shortlistToken})
    assert.ok(!updated.doctors[0].slots.some(s=>s.slotId===slot.slotId))
    db.close();db=createMatchedBookings(path,{now:()=>now})
    assert.equal(db.list(doctor,'p1')[0].bookingId,booked.bookingId)
    assert.equal(db.book(voice,input).bookingId,booked.bookingId)
    now+=600001
    assert.throws(()=>db.book(voice,{...input,requestKey:'expired',intakeId:'visit2'}),e=>e.code==='expired_or_invalid_shortlist')
  } finally {db.close();rmSync(dir,{recursive:true,force:true})}
})
