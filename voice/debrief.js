'use strict'
// Doctor Debrief (post-visit): calls the doctor after the visit, reads the
// instructions they confirmed, saves them for the doctor and schedules the
// patient follow-up job in memory. GET /debriefs/:bookingId is what the
// Telegram bot polls to send the patient the same written instructions.
const fs=require('node:fs')
const {interpretDebrief}=require('./bolna')
const validId=x=>typeof x==='string' && /^[\w-]{1,100}$/.test(x)
const optText=(x,max)=>x==null || (typeof x==='string' && x.length<=max)
const LANGUAGE_NAMES={en:'English',hi:'Hindi',kn:'Kannada',ta:'Tamil',te:'Telugu'}
const IST=5.5*3600e3

// 10:00 IST, `days` after the visit day (or today).
function dueAfter(days,from) {
  const ist=new Date(from+IST)
  return new Date(Date.UTC(ist.getUTCFullYear(),ist.getUTCMonth(),ist.getUTCDate()+days,10,0)-IST).toISOString()
}

function debriefs(app,{env,live,bolna,fetcher=fetch,now=Date.now,log=console,mockDelayMs=3000}) {
  const entries=new Map()
  const file=env.DEBRIEF_STATE_FILE
  const KEEP=['intakeId','patientId','patientName','doctor','startsAt','language','concern','executionId','uncertain','startedAt','status','instructions','followup','error']
  const accepted=live?{status:'queued',mode:'live'}:{status:'simulated',mode:'mock'}
  if(file && fs.existsSync(file)) {
    for(const [id,e] of Object.entries(JSON.parse(fs.readFileSync(file,'utf8')))) {
      if(e.status==='dispatching') Object.assign(e,{status:'failed',error:'dial_status_unknown',uncertain:true})
      entries.set(id,{...e,call:Promise.resolve(accepted)})
    }
  }
  function save() {
    if(!file) return
    const out=Object.fromEntries([...entries].filter(([,e])=>e.executionId || e.uncertain || e.status==='dispatching' || !live)
      .map(([id,e])=>[id,Object.fromEntries(KEEP.filter(k=>e[k]!==undefined).map(k=>[k,e[k]]))]))
    fs.writeFileSync(file+'.tmp',JSON.stringify(out),{mode:0o600}); fs.renameSync(file+'.tmp',file)
  }

  async function memoryPost(path,body) {
    const r=await fetcher(env.MEMORY_URL+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+env.DOCTOR_MEMORY_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body)})
    const data=await r.json().catch(()=>({}))
    if(!r.ok) throw Object.assign(Error(data.error||'memory_'+r.status),{code:data.error,status:r.status})
    return data
  }

  // Confirmed instructions -> follow-up job (which also saves them as a doctor
  // note), or just the note when no follow-up date was given.
  async function record(e) {
    const dueAt=e.followup.dueAt
    if(!e.patientId || !env.MEMORY_URL || !env.DOCTOR_MEMORY_TOKEN) {
      e.followup.reason='memory_not_configured'
      e.status=live?'needs_review':'complete'
      if(live) e.error='memory_not_configured'
      return
    }
    try {
      if(dueAt) {
        const job=await memoryPost('/v1/followups',{patientId:e.patientId,encounterId:e.intakeId,instructions:e.instructions,dueAt,language:e.language})
        e.followup={status:'scheduled',id:job.id,dueAt:job.dueAt}
      } else {
        await memoryPost('/v1/doctor-notes',{patientId:e.patientId,encounterId:e.intakeId,
          text:e.instructions,requestKey:'debrief-'+(e.executionId||e.intakeId)})
        e.followup.reason='no_followup_date'
      }
      e.status='complete'
      delete e.error
    } catch(err) {
      e.error=err.code||'memory_unavailable'
      if(err.status>=400 && err.status<500 && err.status!==429) e.status='needs_review'
      log.error('[voice] debrief not saved',e.intakeId,e.error)
    }
  }

  async function settle(e,result) {
    if(result.state==='pending') return
    if(result.state==='failed') Object.assign(e,{status:'failed',error:result.error})
    else if(!result.confirmed || !result.instructions || result.instructions.length>4000)
      Object.assign(e,{status:'needs_review',error:'doctor_review_required'})
    else {
      // FOLLOWUP_DAY_MINUTES (demo only) turns "in 3 days" into 3 x N minutes from now.
      const dayMinutes=Number(env.FOLLOWUP_DAY_MINUTES)
      const dueAt=result.followupDueAt && !(dayMinutes>0) ? result.followupDueAt : !result.followupInDays ? null :
        dayMinutes>0 ? new Date(now()+result.followupInDays*dayMinutes*60000).toISOString() :
        dueAfter(result.followupInDays,Date.parse(e.startsAt)||now())
      // Checkpoint the confirmed read-back before saving it. A temporary
      // memory outage must retry the write, never the call.
      e.status='saving'
      e.instructions=result.instructions
      e.followup={status:'not_scheduled',...(dueAt?{dueAt}:{})}
      save()
      await record(e)
    }
    log.log('[voice] debrief',e.status,e.intakeId,e.followup?.status||'')
    save()
  }

  function refresh(e,timerElapsed=false) {
    if(e.checking) return e.checking
    if(!['pending','saving'].includes(e.status)) return
    if(e.checkedAt!=null && now()-e.checkedAt<5000) return
    if(!live && !timerElapsed && e.status==='pending' && now()-e.startedAt<mockDelayMs) return
    e.checking=(async()=>{
      try {
        if(e.status==='saving') {await record(e);save();return}
        if(!live) {
          await settle(e,{state:'complete',confirmed:true,followupInDays:3,
            instructions:'Simulated visit notes (mock mode, not real medical advice): the doctor reviewed the visit and asked for a check-in in 3 days.'})
        } else if(e.executionId) {
          const result=interpretDebrief(await bolna.getExecution(e.executionId))
          if(result.state==='pending' && now()-e.startedAt>15*60000)
            await settle(e,{state:'failed',error:'debrief_timeout'})
          else await settle(e,result)
        }
      } catch(err) { log.error('[voice] debrief check failed',err.message) }
      finally { e.checkedAt=now(); e.checking=null }
    })()
    return e.checking
  }

  function place(key,input) {
    let e=entries.get(key)
    if(e) return e.uncertain ? Promise.reject(Object.assign(Error('debrief_status_unknown'),{uncertain:true})) : e.call
    e={...input,status:live?'dispatching':'pending',startedAt:now()}
    entries.set(key,e)
    try {save()} catch(err) {entries.delete(key);throw err}
    if(!live) {
      log.log('[voice] simulated debrief',key)
      e.call=Promise.resolve(accepted)
      setTimeout(()=>refresh(e,true),mockDelayMs).unref?.()
      return e.call
    }
    e.call=bolna.placeCall({agentId:env.BOLNA_DEBRIEF_AGENT_ID,to:live.doctorPhone,from:live.fromNumber,
      userData:{booking_id:key,patient_name:e.patientName||'the patient',
        patient_language:LANGUAGE_NAMES[e.language]||e.language,brief:e.brief}})
      .then(id=>{ e.executionId=id; e.status='pending'; delete e.brief; save(); log.log('[voice] debrief call queued',key); return accepted },
        err=>{
          if(!err.uncertain && !(err.status>=500)) {entries.delete(key);save()}
          else { err.uncertain=true; e.uncertain=true; e.status='failed'; e.error='dial_status_unknown'; save() }
          log.error('[voice] debrief call not started',key,err.message,err.detail||'')
          throw err
        })
    e.call.catch(()=>{})
    return e.call
  }

  app.post('/debriefs',async(req,res)=>{
    const {bookingId,intakeId,patientId,patientName,doctor,startsAt,language,brief,concern}=req.body||{}
    if(!validId(bookingId) || !validId(intakeId) || (patientId!=null && !validId(patientId)) || typeof brief!=='string' || !brief.trim() || brief.length>1000 ||
      !optText(patientName,60) || !optText(doctor,100) || !optText(startsAt,40) || !optText(concern,1000) || !Object.hasOwn(LANGUAGE_NAMES,language))
      return res.status(400).json({error:'invalid_input'})
    const previous=entries.get(bookingId)
    if(previous && (previous.patientId!==patientId || previous.intakeId!==intakeId))
      return res.status(409).json({error:'booking_mismatch'})
    if(live && !env.BOLNA_DEBRIEF_AGENT_ID) return res.status(503).json({error:'debrief_not_configured'})
    try {
      return res.status(202).json({bookingId,...await place(bookingId,{intakeId,patientId,patientName,doctor,startsAt,language,brief,concern})})
    } catch(err) { return res.status(502).json({error:err.uncertain?'debrief_status_unknown':'debrief_not_started'}) }
  })

  // status: pending | complete (doctor confirmed; instructions are safe to
  // share with the patient) | needs_review | failed.
  app.get('/debriefs/:bookingId',async(req,res)=>{
    const e=validId(req.params.bookingId) && entries.get(req.params.bookingId)
    if(!e) return res.status(404).json({error:'not_found'})
    await refresh(e)
    res.set('Cache-Control','no-store')
    res.json({bookingId:req.params.bookingId,status:e.status,...(e.status==='complete'?{instructions:e.instructions,doctor:e.doctor||null}:{}),
      ...(e.followup?{followup:e.followup}:{}),...(e.error?{error:e.error}:{})})
  })

  let timer
  return {
    // For the follow-up call: names and context the Follow-up agent's prompt uses.
    contextFor(patientId,encounterId) {
      for(const [bookingId,e] of entries) if(e.patientId===patientId && e.intakeId===encounterId)
        return {bookingId,patientName:e.patientName,doctor:e.doctor,concern:e.concern}
      return null
    },
    start() { timer=setInterval(()=>{ for(const e of entries.values()) refresh(e) },10000); timer.unref() },
    stop() { clearInterval(timer) },
  }
}
module.exports={debriefs,dueAfter}
