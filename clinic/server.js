import express from 'express'
import { calendar, clinic } from './clinic.js'
import { googleCalendar, googleSlots } from './google-calendar.js'
import { calCom } from './cal-com.js'
import { connectCalendarMcp } from './calendar-client.js'
const app = express()
let calendarBackend,slots
if(process.env.CALENDAR_MODE==='calcom') {
  calendarBackend=calCom({apiKey:process.env.CALCOM_API_KEY,
    eventTypes:{'Dr A':Number(process.env.CALCOM_EVENT_DR_A),'Dr B':Number(process.env.CALCOM_EVENT_DR_B)},
    attendeeEmail:process.env.CALCOM_TEST_EMAIL})
  slots=await calendarBackend.initialSlots()
}
if(process.env.CALENDAR_MODE==='google') {
  const calendarIds={'Dr A':process.env.GOOGLE_CALENDAR_DR_A,'Dr B':process.env.GOOGLE_CALENDAR_DR_B}
  const {callTool}=await connectCalendarMcp()
  calendarBackend=googleCalendar({calendarIds,callTool})
  slots=googleSlots(Date.now())
}
// Extra synthetic appointments for the languages offered by the intake UI.
// The calendar adapters keep their own verified doctor and slot lists.
if(!calendarBackend && process.env.MEMORY_TOKEN==='demo-intake-token') {
  const now=Date.now()
  slots=calendar(now)
  for(const [i,language] of ['hi','ta','te'].entries()) {
    slots.push({slotId:'demo-'+language,doctor:'Dr '+['C','D','E'][i],language,
      startsAt:new Date(Math.ceil(now/60000)*60000+(45+30*i)*60000).toISOString()})
  }
}
app.use(clinic({calendarBackend,slots}))
const port=Number(process.env.CLINIC_PORT??3002)
app.listen(port,'127.0.0.1',()=>console.log(`http://127.0.0.1:${port}/doctor`))
