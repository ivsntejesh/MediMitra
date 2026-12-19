import test from 'node:test'
import assert from 'node:assert/strict'
import {createDoctorMatcher} from './doctor-matching.js'

test('ranks within preferences before querying only shortlisted calendars',async()=>{
  const queries=[]
  const matcher=createDoctorMatcher({now:()=>Date.parse('2030-01-01T00:00:00Z'),
    calendar:async ids=>{queries.push(ids);return Object.fromEntries(ids.map(id=>[id,[{slotId:id+'-s',startsAt:'2030-01-02T10:00:00Z'}]]))}})
  const match=matcher.match('voice-1',{concern:'Knee pain on stairs',language:'en',maxFeeInr:950,mode:'video'})
  assert.equal(match.status,'matched')
  assert.deepEqual(match.doctors.map(d=>d.id),['dr-ortho-1','dr-ortho-2','dr-physio-1'])
  assert.equal(queries.length,0)
  const available=await matcher.availability('voice-1',{shortlistToken:match.shortlistToken})
  assert.deepEqual(queries,[match.doctors.map(d=>d.id)])
  assert.equal(available.doctors.length,3)
  await assert.rejects(matcher.availability('other',{shortlistToken:match.shortlistToken}))
  await assert.rejects(matcher.availability('voice-1',{shortlistToken:match.shortlistToken+'x'}))
  assert.equal(queries.length,1)
})
test('handles budget, location, urgent keywords and no matches without calendar calls',()=>{
  const m=createDoctorMatcher()
  const base={concern:'knee pain',language:'en'}
  assert.equal(m.match('v',{...base,maxFeeInr:500}).status,'no_matches')
  assert.equal(m.match('v',{...base,mode:'in_person'}).status,'needs_clarification')
  assert.equal(m.match('v',{...base,mode:'in_person',city:'Mysuru'}).doctors.length,1)
  assert.equal(m.match('v',{...base,concern:'chest pain'}).status,'urgent_review')
  assert.throws(()=>m.match('v',{...base,maxFeeInr:-1}))
})
test('shortlists expire',async()=>{
  let now=Date.now()
  const m=createDoctorMatcher({now:()=>now})
  const r=m.match('v',{concern:'rash',language:'hi'})
  now+=600001
  await assert.rejects(m.availability('v',{shortlistToken:r.shortlistToken}))
})
