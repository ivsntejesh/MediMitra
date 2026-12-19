import express from 'express'
import { clinic } from './clinic.js'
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
app.use(clinic({calendarBackend,slots}))
const port=Number(process.env.CLINIC_PORT??3002)
app.listen(port,'127.0.0.1',()=>console.log(`http://127.0.0.1:${port}/doctor`))
