import test from 'node:test'
import assert from 'node:assert/strict'
import {calCom} from './cal-com.js'

test('Cal.com checks availability and confirms only accepted bookings',async()=>{
  const start='2030-01-01T10:00:00.000Z'
  const calls=[]
  const backend=calCom({apiKey:'test',eventTypes:{'Dr A':1,'Dr B':2},attendeeEmail:'test@example.com',
    fetcher:async(url,options)=>{
      calls.push({url,options})
      return {ok:true,json:async()=>({status:'success',data:url.includes('/slots?')
        ?{'2030-01-01':[{start}]}:{uid:'booking-test',status:'accepted'}})}
    }})
  const slots=await backend.initialSlots(Date.parse(start)-1000)
  assert.equal(slots.length,2)
  assert.deepEqual(await backend.reserve(slots[0],'b1'),{calendarEventId:'booking-test'})
  assert.equal(JSON.parse(calls.at(-1).options.body).eventTypeId,1)
})

test('Cal.com fails closed on provider errors',async()=>{
  const backend=calCom({apiKey:'test',eventTypes:{'Dr A':1,'Dr B':2},
    attendeeEmail:'test@example.com',fetcher:async()=>({ok:false,status:503})})
  await assert.rejects(backend.initialSlots())
})
