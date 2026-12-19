const zone = 'Asia/Kolkata'

export function calCom({apiKey, eventTypes, attendeeEmail, fetcher = fetch}) {
  if (!apiKey || !attendeeEmail || !['Dr A','Dr B'].every(d=>Number.isSafeInteger(eventTypes[d]) && eventTypes[d]>0) ||
      eventTypes['Dr A']===eventTypes['Dr B']) throw new Error('Configure Cal.com key, test attendee email and two distinct event type IDs')
  async function request(path, version, options={}) {
    const response=await fetcher('https://api.cal.com/v2'+path,{
      ...options, signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','cal-api-version':version}
    })
    if(!response.ok) throw new Error('Cal.com request failed: '+response.status)
    const result=await response.json()
    if(result.status!=='success') throw new Error('Invalid Cal.com response')
    return result.data
  }
  async function times(doctor,start,end) {
    const query=new URLSearchParams({eventTypeId:String(eventTypes[doctor]),start:new Date(start).toISOString(),
      end:new Date(end).toISOString(),timeZone:zone})
    const data=await request('/slots?'+query,'2024-09-04')
    if(!data || typeof data!=='object') throw new Error('Invalid slots')
    return Object.values(data).flat().map(s=>Date.parse(s.start)).filter(Number.isFinite)
  }
  const doctors=['Dr A','Dr B']
  return {
    async initialSlots(now=Date.now()) {
      const lists=await Promise.all(doctors.map(async doctor=>
        (await times(doctor,now,now+7*86400000)).slice(0,5).map(start=>({
          slotId:'cal'+eventTypes[doctor]+'-'+start,doctor,startsAt:new Date(start).toISOString(),languages:['en','kn']
        }))))
      return lists.flat()
    },
    async available(slots) {
      if(!slots.length) return []
      const lists=await Promise.all(doctors.map(async doctor=>{
        const candidates=slots.filter(s=>s.doctor===doctor)
        if(!candidates.length) return []
        const starts=await times(doctor,Math.min(...candidates.map(s=>Date.parse(s.startsAt))),
          Math.max(...candidates.map(s=>Date.parse(s.startsAt)))+1800000)
        return candidates.filter(s=>starts.includes(Date.parse(s.startsAt)))
      }))
      return lists.flat()
    },
    async reserve(slot,bookingId) {
      if(!(await this.available([slot])).length) return null
      const data=await request('/bookings','2024-08-13',{method:'POST',body:JSON.stringify({
        eventTypeId:eventTypes[slot.doctor],start:slot.startsAt,
        attendee:{name:'MediMitra test patient',email:attendeeEmail,timeZone:zone},
        metadata:{source:'MediMitra demo',bookingId}
      })})
      if(!data?.uid || data.status!=='accepted') throw new Error('Booking not confirmed')
      return {calendarEventId:data.uid}
    }
  }
}
