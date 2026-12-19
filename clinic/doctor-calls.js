import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs'

const minute=60_000
const languages={en:'English',kn:'Kannada',hi:'Hindi',ta:'Tamil',te:'Telugu'}
const visitTime=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'})
const requestError=(status,code)=>Object.assign(Error(code),{status,code})

export function doctorCalls({voice,now,schedule,bookings,memory,env=process.env}) {
  const secret=env.DOCTOR_CALL_SECRET
  const stateFile=env.CLINIC_VISITS_FILE
  const duration=Number(env.DEBRIEF_AFTER_MINUTES)
  const after=(Number.isFinite(duration) && duration>0 ? duration : 30)*minute
  const matched=new Map()
  const pending=new Map()
  const headers=token=>({'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})})

  // On restart, reconcile in-flight sends by booking ID with the voice service.
  // Never turn a previous mock rehearsal into a live call.
  function save() {
    if(!stateFile) return
    const data={bookings:[...bookings.values()],matched:[...matched.values()]}
    writeFileSync(stateFile+'.tmp',JSON.stringify(data),{mode:0o600})
    renameSync(stateFile+'.tmp',stateFile)
  }
  async function request(url,method,token,body) {
    let response,data
    try {
      response=await fetch(url,{method,headers:headers(token),redirect:'error',
        body:body && JSON.stringify(body),signal:AbortSignal.timeout(12000)})
      data=await response.json()
    } catch {throw requestError(503,'service_unavailable')}
    if(!response.ok) throw requestError(response.status,data.error||'service_unavailable')
    return data
  }
  function matchedVisit(id,token) {
    if(!env.MEMORY_URL || !token) throw requestError(401,'doctor_credential_required')
    return request(env.MEMORY_URL+'/v1/matched-bookings/'+id+'/visit','POST',token,{})
  }
  function payload(b) {
    if(!b.summary?.trim()) throw requestError(409,'summary_missing')
    const {bookingId,intakeId,language,patientName,startsAt}=b
    const summary=b.summary.trim()
    const text='Your '+visitTime.format(Date.parse(startsAt))+' IST patient prefers '+(languages[language]||language)+
      '. Patient reports: '+summary+(b.unknowns?.length?' Unknown: '+b.unknowns.join(', ')+'.':'')
    return {bookingId,intakeId,language,patientName,startsAt,doctor:b.doctorName||b.doctor,
      patientId:b.patientId||env.MEMORY_PATIENT_ID,brief:text.slice(0,1000),concern:summary.slice(0,1000)}
  }

  // A timer, a CLI request and a dashboard click can arrive at the same time.
  // Share the request here, and let voice deduplicate across process restarts.
  function dispatch(b,kind,manual=false) {
    const debrief=kind==='debrief'
    const prop=debrief?'debriefState':'state'
    const key=kind+'-'+b.bookingId
    if(pending.has(key)) return pending.get(key)
    if(!debrief && b.debriefState && b.debriefState!=='failed') {
      if(manual) throw requestError(409,'visit_already_finished')
      return
    }
    if(['queued','simulated'].includes(b[prop])) return {status:b[prop],mode:b[prop]==='queued'?'live':'mock',existing:true}
    if(!manual && b[prop]==='failed') return
    const task=(async()=>{
      b[prop]='sending'
      try {
        save()
        const visit=b.doctorId && !manual ? await matchedVisit(b.bookingId,env.DOCTOR_MEMORY_TOKEN) : b
        const data=await request(voice+(debrief?'/debriefs':'/briefings'),'POST',secret,payload(visit))
        if(data.bookingId!==b.bookingId || !(data.mode==='live' && data.status==='queued' ||
            data.mode==='mock' && data.status==='simulated')) throw requestError(503,'invalid_voice_response')
        b[prop]=data.status
        return data
      } catch(err) {
        b[prop]='failed'
        throw err
      } finally {save()}
    })().finally(()=>pending.delete(key))
    pending.set(key,task)
    return task
  }
  function arm(b) {
    const start=Date.parse(b.startsAt)
    const end=start+after
    const run=async kind=>{
      try {return await dispatch(b,kind)}
      catch(err) {console.error('[clinic]',kind,b.bookingId,err.code||'dispatch_failed')}
    }
    // Do not call for stale appointments after a long outage.
    if(end>=now()-60*minute && (!b.debriefState || b.debriefState==='sending'))
      schedule(()=>run('debrief'),Math.max(0,end-now()))?.unref?.()
    if(start>now() && ['scheduled','sending'].includes(b.state))
      schedule(()=>run('brief'),Math.max(0,start-10*minute-now()))?.unref?.()
  }
  function register(b) {
    bookings.set(b.bookingId,b)
    save()
    arm(b)
  }
  if(stateFile && existsSync(stateFile)) {
    const stored=JSON.parse(readFileSync(stateFile,'utf8'))
    for(const b of stored.bookings) {bookings.set(b.bookingId,b);arm(b)}
    for(const b of stored.matched) {matched.set(b.bookingId,b);arm(b)}
  }
  // Matched reservations can also be created directly through memory/MCP.
  // Only enroll future visits. Re-read the encounter at dispatch so that a
  // corrected summary from the end of the intake makes it into the call.
  function track(visit) {
    let b=matched.get(visit.bookingId)
    if(!b) {
      b={bookingId:visit.bookingId,doctorId:visit.doctorId,startsAt:visit.startsAt,state:'scheduled'}
      matched.set(b.bookingId,b)
      if(env.DOCTOR_MEMORY_TOKEN && Date.parse(b.startsAt)>now()) arm(b)
      save()
    }
    return b
  }
  async function sync() {
    if(!env.MEMORY_URL || !env.DOCTOR_MEMORY_TOKEN) return
    try {
      const data=await request(env.MEMORY_URL+'/v1/matched-bookings/list','POST',env.DOCTOR_MEMORY_TOKEN,{})
      for(const visit of data.bookings) if(Date.parse(visit.startsAt)>now()) track(visit)
    } catch {console.error('[clinic] Could not refresh matched appointments')}
  }

  async function handle(req,match) {
    const [,type,id,action]=match
    const token=req.headers?.authorization?.match(/^Bearer (.+)$/)?.[1]
    const isMatched=type==='matched-bookings'
    let b
    if(isMatched) {
      const visit=await matchedVisit(id,token)
      b=Object.assign(track(visit),visit)
    } else {
      b=bookings.get(id)
      if(!b) throw requestError(404,'booking_missing')
      // The standalone mock clinic has no memory service.
      if(memory || action!=='brief' || secret) {
        if(!token || !memory) throw requestError(401,'doctor_credential_required')
        try {await (b.patientId?memory.forPatient(b.patientId):memory).doctorContext(token)}
        catch {throw requestError(403,'doctor_access_denied')}
      }
    }
    if(action==='brief' || action==='debrief') return dispatch(b,action,true)
    const briefing=action==='briefing-result'
    try {
      return await request(voice+(briefing?'/briefings/':'/debriefs/')+id,'GET',secret)
    } catch(err) {
      if(err.status!==404) throw err
      const state=briefing?b.state:b.debriefState
      return {bookingId:id,status:state==='failed'?'failed':state==='queued'?'unknown':'scheduled',
        dueAt:new Date(Date.parse(b.startsAt)+(briefing?-10*minute:after)).toISOString()}
    }
  }
  return {register,sync,handle}
}
