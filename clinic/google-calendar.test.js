import test from 'node:test'
import assert from 'node:assert/strict'
import { googleCalendar, googleSlots } from './google-calendar.js'

test('Calendar MCP hides overlapping events and reconciles a booking retry',async()=>{
  const slots=googleSlots(Date.parse('2026-12-19T12:00:00+05:30'))
  const [first,second]=slots
  const createCalls=[]
  const events={a:[],b:[{id:'blocking',status:'confirmed',summary:'Unavailable',
    start:{dateTime:second.startsAt},end:{dateTime:'2026-12-19T13:00:00+05:30'}}]}
  const adapter=googleCalendar({calendarIds:{'Dr A':'a','Dr B':'b'},callTool:async(name,args)=>{
    if(name==='list_events') return {events:events[args.calendarId]}
    assert.equal(name,'create_event')
    createCalls.push(args)
    assert.equal(args.notificationLevel,'NONE')
    assert.deepEqual(args.attendees,[])
    const event={id:'booked',summary:args.summary,status:'confirmed',
      start:{dateTime:args.startTime+'+05:30'},end:{dateTime:args.endTime+'+05:30'}}
    events[args.calendarId].push(event)
    return event
  }})
  assert.deepEqual(await adapter.available([first,second]),[first])
  assert.equal(await adapter.reserve(second,'id-2'),null)
  assert.equal((await adapter.reserve(first,'id-1')).calendarEventId,'booked')
  assert.deepEqual(await adapter.available([first,second]),[])
  assert.equal((await adapter.reserve(first,'id-1')).calendarEventId,'booked')
  assert.equal(await adapter.reserve(first,'competing'),null)
  assert.equal(createCalls.length,1)
  assert.equal(createCalls[0].summary,'MediMitra TEST booking id-1')
})

test('Calendar MCP failures do not fall back to seeded availability',async()=>{
  const adapter=googleCalendar({calendarIds:{'Dr A':'a','Dr B':'b'},callTool:async()=>{throw Error('offline')}})
  const [slot]=googleSlots(Date.now())
  await assert.rejects(adapter.available([slot]),/offline/)
  await assert.rejects(adapter.reserve(slot,'id-1'),/offline/)
})
