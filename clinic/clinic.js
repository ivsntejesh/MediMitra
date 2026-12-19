import {readFileSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {memoryClient} from '../memory/client.js'
import {matchedProxy} from './matched-proxy.js'
const page = readFileSync(new URL('./doctor.html',import.meta.url))
const assets = {
  '/doctor.css':['text/css; charset=utf-8',readFileSync(new URL('./doctor.css',import.meta.url))],
  '/doctor.js':['text/javascript; charset=utf-8',readFileSync(new URL('./doctor.js',import.meta.url))]
}
const minute = 60000
export function calendar(now) {
  return ['Dr A','Dr B'].map((doctor,i)=>({
    doctor, slotId:'s'+(i+1), language:'en', languages:['en','kn'],
    startsAt:new Date(Math.ceil(now/minute)*minute+(330+30+60*i)*minute)
      .toISOString().slice(0,19)+'+05:30'
  }))
}
const valid = x=>typeof x==='string' && x.trim().length>0 && x.length<=1000
const id = x=>valid(x) && /^[\w-]{1,100}$/.test(x)
const supportsLanguage = (slot,language)=>(slot.languages??[slot.language]).includes(language)
const languageNames={en:'English',kn:'Kannada',hi:'Hindi'}
const visitTime=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'})
export function clinic({now=Date.now, slots=calendar(now()), schedule=setTimeout,
  voice=process.env.VOICE_URL || 'http://127.0.0.1:3001', calendarBackend, memory=process.env.MEMORY_URL?memoryClient():null}={}) {
  const bookings=new Map(), reserved=new Set()
  let bookingQueue=Promise.resolve()
  async function send(b,manual=false) {
    if(b.state!=='scheduled' && !(manual && b.state==='failed')) return
    b.state='sending'
    const {bookingId,intakeId,brief,patientId}=b
    try {
      const r=await fetch(voice+'/briefings',{method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
        body:JSON.stringify({bookingId,intakeId,brief,patientId})})
      const data=await r.json()
      if(r.status!==202 || data.bookingId!==bookingId ||
        !(data.status==='queued' && data.mode==='live' ||
          data.status==='simulated' && data.mode==='mock')) throw Error()
      b.state=data.status
    } catch { b.state='failed' }
  }
  // Post-visit Doctor Debrief call: the doctor confirms what they advised, and
  // voice turns it into the patient's written instructions and follow-up call.
  async function debrief(b,manual=false) {
    if(b.debriefState && !(manual && b.debriefState==='failed')) return
    b.debriefState='sending'
    try {
      const r=await fetch(voice+'/debriefs',{method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
        body:JSON.stringify({bookingId:b.bookingId,intakeId:b.intakeId,patientId:b.patientId,patientName:b.patientName,
          doctor:b.doctor,startsAt:b.startsAt,language:b.language,brief:b.brief.slice(0,1000),concern:b.summary.slice(0,1000)})})
      const data=await r.json()
      if(r.status!==202 || data.bookingId!==b.bookingId) throw Error()
      b.debriefState=data.status
    } catch { b.debriefState='failed' }
  }
  const debriefAfter=(Number(process.env.DEBRIEF_AFTER_MINUTES)||30)*minute
  return async (req,res)=>{
    function reply(code,data) {
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify(data))
    }
    const error=(code,error)=>reply(code,{error})
    try {
      const {pathname,searchParams}=new URL(req.url,'http://localhost')
      const route=req.method+' '+pathname
      if(route==='GET /workspace/config') return reply(200,{demo:process.env.MEMORY_TOKEN==='demo-intake-token'})
      if(route==='GET /health') return reply(200,{ok:true})
      if(req.method==='GET' && assets[pathname]) {
        res.writeHead(200,{'Content-Type':assets[pathname][0],'Cache-Control':'no-cache'})
        return res.end(assets[pathname][1])
      }
      if(route==='GET /doctor'){
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
        return res.end(page)
      }
      if(route==='GET /slots'){
        const lang=searchParams.get('language')??'en'
        const candidates=slots.filter(s=>supportsLanguage(s,lang) &&
          !reserved.has(s.slotId) && Date.parse(s.startsAt)>now())
        const available=calendarBackend?await calendarBackend.available(candidates):candidates
        return reply(200,{slots:available.filter(s=>!reserved.has(s.slotId) && Date.parse(s.startsAt)>now())
          .map(({slotId,doctor,startsAt})=>({slotId,doctor,language:lang,startsAt}))})
      }
      if(route==='POST /matched-bookings' || route==='POST /matched-bookings/list' || /^POST \/matched-bookings\/[\w-]+\/(context|notes|followup)$/.test(route))
        return await matchedProxy(req,res,{url:process.env.MEMORY_URL,patientId:process.env.MEMORY_PATIENT_ID})
      if(route==='POST /workspace/demo-visit') {
        if(process.env.MEMORY_TOKEN!=='demo-intake-token' || !process.env.MEMORY_URL)
          return error(403,'demo_only')
        const call=async(path,body)=>{
          const response=await fetch(process.env.MEMORY_URL+path,{method:'POST',redirect:'error',
            headers:{'Content-Type':'application/json',Authorization:'Bearer demo-intake-token'},
            signal:AbortSignal.timeout(5000),body:JSON.stringify(body)})
          const data=await response.json()
          if(!response.ok) throw Error('demo unavailable')
          return data
        }
        const match=await call('/v1/doctor-match',{concern:'Knee pain on stairs',language:'en',maxFeeInr:950,mode:'video'})
        const availability=await call('/v1/doctor-availability',{shortlistToken:match.shortlistToken})
        const selected=availability.doctors.find(d=>d.slots.length)
        if(!selected) return error(409,'no_demo_slots')
        const intakeId='sample-'+randomUUID()
        const booking=await call('/v1/matched-bookings',{patientId:'demo-patient',intakeId,doctorId:selected.doctorId,
          slotId:selected.slots[0].slotId,shortlistToken:match.shortlistToken,requestKey:intakeId,confirmed:true})
        await memory.update(intakeId,'Synthetic example: knee discomfort on stairs since Saturday.',intakeId)
        return reply(201,booking)
      }
      if(route==='POST /workspace/legacy') {
        if(!memory) return error(503,'memory_unavailable')
        const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        if(!bearer) return error(401,'doctor_credential_required')
        let raw=''
        for await(const chunk of req){raw+=chunk;if(raw.length>1000)return error(400,'invalid_body')}
        let patientId
        try { patientId=JSON.parse(raw).patientId } catch { return error(400,'invalid_json') }
        if(patientId!=null && !id(patientId)) return error(400,'invalid_patient')
        try {
          if(patientId!=null){
            await memory.forPatient(patientId).doctorContext(bearer)
            return reply(200,{bookings:[...bookings.values()].filter(b=>(b.patientId??'demo-patient')===patientId)})
          }
          const visible=[]
          await memory.doctorContext(bearer)
          for(const b of bookings.values()){
            try { await memory.forPatient(b.patientId??'demo-patient').doctorContext(bearer); visible.push(b) } catch {}
          }
          return reply(200,{bookings:visible})
        } catch { return error(403,'doctor_access_denied') }
      }
      if(route==='GET /bookings') return reply(200,{bookings:[...bookings.values()]})
      if(route==='POST /doctor-context') {
        if(!memory) return error(503,'memory_unavailable')
        const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        if(!bearer) return error(401,'doctor_credential_required')
        try { return reply(200,await memory.doctorContext(bearer)) }
        catch { return error(403,'doctor_access_denied') }
      }
      const historyRoute=route.match(/^POST \/bookings\/([\w-]+)\/context$/)
      if(historyRoute) {
        if(!memory) return error(503,'memory_unavailable')
        const b=bookings.get(historyRoute[1])
        if(!b) return error(404,'booking_missing')
        const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        if(!bearer) return error(401,'doctor_credential_required')
        try { return reply(200,await (b.patientId?memory.forPatient(b.patientId):memory).doctorContext(bearer)) }
        catch { return error(403,'doctor_access_denied') }
      }
      const briefingRoute=route.match(/^POST \/bookings\/([\w-]+)\/briefing-result$/)
      if(briefingRoute){
        const b=bookings.get(briefingRoute[1])
        if(!b) return error(404,'booking_missing')
        const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        if(!bearer || !memory) return error(401,'doctor_credential_required')
        try { await (b.patientId?memory.forPatient(b.patientId):memory).doctorContext(bearer) }
        catch { return error(403,'doctor_access_denied') }
        try {
          const response=await fetch(voice+'/briefings/'+b.bookingId,{signal:AbortSignal.timeout(12000)})
          if(!response.ok) return error(503,'briefing_unavailable')
          const result=await response.json()
          if(result.status==='complete') b.briefingResult=result
          return reply(200,b.briefingResult||result)
        } catch { return error(503,'briefing_unavailable') }
      }
      const noteRoute=route.match(/^POST \/bookings\/([\w-]+)\/notes$/)
      if(noteRoute) {
        if(!memory) return error(503,'memory_unavailable')
        const b=bookings.get(noteRoute[1])
        if(!b) return error(404,'booking_missing')
        const bearer=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        if(!bearer) return error(401,'doctor_credential_required')
        let raw=''
        for await(const chunk of req) { raw+=chunk; if(raw.length>16000) return error(400,'invalid_body') }
        let data
        try { data=JSON.parse(raw) } catch { return error(400,'invalid_json') }
        if(!valid(data?.text) || !id(data?.requestKey)) return error(400,'invalid_note')
        try { return reply(200,await (b.patientId?memory.forPatient(b.patientId):memory).doctorNote(b.intakeId,data.text,data.requestKey,bearer)) }
        catch { return error(503,'note_not_saved_check_credential') }
      }
      const debriefRoute=route.match(/^POST \/bookings\/([\w-]+)\/debrief$/)
      if(debriefRoute){
        const b=bookings.get(debriefRoute[1])
        if(!b) return error(404,'booking_missing')
        await debrief(b,true)
        return b.debriefState==='failed'?error(503,'voice_unavailable'):reply(200,{status:b.debriefState})
      }
      const trigger=route.match(/^POST \/bookings\/([\w-]+)\/brief$/)
      if(trigger){
        const b=bookings.get(trigger[1])
        if(!b) return error(404,'booking_missing')
        await send(b,true)
        return b.state==='failed'?error(503,'voice_unavailable'):reply(200,{status:b.state})
      }
      if(route!=='POST /bookings') return error(404,'not_found')
      let body=''
      req.setEncoding('utf8')
      for await(const chunk of req){
        body+=chunk
        if(body.length>16000) return error(400,'invalid_body')
      }
      let input
      try { input=JSON.parse(body)??{} } catch { return error(400,'invalid_json') }
      const {intakeId,slotId,language,summary,unknowns,patientId,patientName}=input
      if((patientId!==undefined && !id(patientId)) || !id(intakeId)||!id(slotId)||!valid(language)||!valid(summary)||
        !Array.isArray(unknowns)||!unknowns.every(valid)||(patientName!==undefined && !(valid(patientName) && patientName.length<=60))) return error(400,'invalid_booking')
      const slot=slots.find(s=>s.slotId===slotId)
      if(!slot) return error(404,'slot_missing')
      if(!supportsLanguage(slot,language)) return error(400,'language_mismatch')
      const confirmation=bookingId=>({bookingId,intakeId,slotId,status:'confirmed'})
      // Serialize the recheck and Calendar write so competing requests cannot both confirm.
      const previous=bookingQueue
      let finish
      bookingQueue=new Promise(resolve=>{finish=resolve})
      await previous
      try {
        for(const b of bookings.values()) if(b.intakeId===intakeId){
          if(b.slotId===slotId && b.patientId===patientId && b.language===language && b.summary===summary &&
            JSON.stringify(b.unknowns)===JSON.stringify(unknowns)) return reply(200,confirmation(b.bookingId))
          return error(409,'intake_already_booked')
        }
        const start=Date.parse(slot.startsAt)
        if(reserved.has(slotId)||start<=now()) return error(409,'slot_taken')
        const bookingId=calendarBackend
          ?createHash('sha256').update(JSON.stringify([intakeId,slotId,language,summary,unknowns])).digest('hex').slice(0,32)
          :randomUUID()
        const calendarEvent=calendarBackend?await calendarBackend.reserve(slot,bookingId):{}
        if(!calendarEvent) return error(409,'slot_taken')
        const brief=`Your ${visitTime.format(start)} IST patient prefers ${languageNames[language]??language}. `+
          'Patient reports: '+summary+(unknowns.length?' Unknown: '+unknowns.join(', ')+'.':'')
        const b={doctor:slot.doctor,startsAt:slot.startsAt,language,patientId,patientName,
          ...confirmation(bookingId),summary,unknowns,brief,state:'scheduled',...calendarEvent}
        reserved.add(slotId)
        bookings.set(bookingId,b)
        console.log('Confirmed intake',intakeId)
        schedule(()=>debrief(b),Math.max(0,start+debriefAfter-now()))?.unref?.()
        schedule(()=>send(b),Math.max(0,start-10*minute-now()))?.unref?.()
        return reply(201,confirmation(bookingId))
      } finally { finish() }
    } catch {
      return error(503,'unavailable')
    }
  }
}
