const minute = 60000
const zone = 'Asia/Kolkata'
export const appointmentMinutes = 30

const ist = time => new Date(time + 330 * minute).toISOString().slice(0,19)
const endsAt = slot => Date.parse(slot.startsAt) + appointmentMinutes * minute
const timestamp = value => Date.parse(value.dateTime ?? `${value.date}T00:00:00+05:30`)

function overlaps(event,slot) {
  if(event.status==='cancelled' || event.transparency==='transparent' || event.availability==='AVAILABILITY_FREE') return false
  const start=timestamp(event.start), end=timestamp(event.end)
  if(!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('Invalid calendar event time')
  return start<endsAt(slot) && end>Date.parse(slot.startsAt)
}

export function googleCalendar({calendarIds, callTool}) {
  if(!calendarIds['Dr A'] || !calendarIds['Dr B'] || calendarIds['Dr A']===calendarIds['Dr B']) {
    throw new Error('Configure two distinct test calendars')
  }

  async function events(doctor,start,end) {
    const result=[]
    let pageToken
    do {
      const page=await callTool('list_events',{
        calendarId:calendarIds[doctor],startTime:ist(start),endTime:ist(end),
        timeZone:zone,pageSize:100,...(pageToken?{pageToken}:{})
      })
      if(!Array.isArray(page.events) && !page.summary) throw new Error('Invalid Calendar MCP response')
      result.push(...(page.events??[]))
      pageToken=page.nextPageToken
    } while(pageToken)
    return result
  }

  return {
    async available(slots) {
      const groups=await Promise.all([...new Set(slots.map(slot=>slot.doctor))].map(async doctor=>{
        const candidates=slots.filter(slot=>slot.doctor===doctor)
        const busy=await events(doctor,Math.min(...candidates.map(s=>Date.parse(s.startsAt))),
          Math.max(...candidates.map(endsAt)))
        return candidates.filter(slot=>!busy.some(event=>overlaps(event,slot)))
      }))
      return groups.flat().sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt))
    },
    async reserve(slot,bookingId) {
      const start=Date.parse(slot.startsAt), end=endsAt(slot)
      const summary=`MediMitra TEST booking ${bookingId}`
      const busy=(await events(slot.doctor,start,end)).filter(event=>overlaps(event,slot))
      // Reconcile a previous create whose HTTP response was lost before retrying.
      const existing=busy.find(event=>event.summary===summary && timestamp(event.start)===start && timestamp(event.end)===end)
      if(existing?.id && (!existing.status || existing.status==='confirmed')) {
        return {calendarEventId:existing.id, calendarEventUrl:existing.htmlLink}
      }
      if(busy.length) return null
      const event=await callTool('create_event',{
        calendarId:calendarIds[slot.doctor],summary,startTime:ist(start),endTime:ist(end),timeZone:zone,
        availability:'AVAILABILITY_BUSY',visibility:'private',notificationLevel:'NONE',
        attendees:[],addGoogleMeetUrl:false,useDefaultReminders:false
      })
      if(!event.id || (event.status && event.status!=='confirmed') || timestamp(event.start)!==start || timestamp(event.end)!==end) {
        throw new Error('Calendar creation could not be verified')
      }
      return {calendarEventId:event.id,calendarEventUrl:event.htmlLink}
    }
  }
}

export function googleSlots(now) {
  const first=Math.ceil((now+30*minute)/(appointmentMinutes*minute))*appointmentMinutes*minute
  return Array.from({length:5},(_,i)=>['Dr A','Dr B'].map((doctor,j)=>{
    const start=first+i*appointmentMinutes*minute
    return {slotId:`g${j+1}-${start}`,doctor,language:'en',languages:['en','kn'],startsAt:ist(start)+'+05:30'}
  })).flat()
}
