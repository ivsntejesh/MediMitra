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
  const KEEP=['intakeId','patientId','patientName','doctor','startsAt','language','concern','executionId','uncertain','status','instructions','followup','error']
  if(file && fs.existsSync(file))
    for(const [id,e] of Object.entries(JSON.parse(fs.readFileSync(file,'utf8')))) entries.set(id,{...e,call:Promise.resolve()})
  function save() {
    if(!file) return
    const out=Object.fromEntries([...entries].filter(([,e])=>e.executionId || e.uncertain || !live)
      .map(([id,e])=>[id,Object.fromEntries(KEEP.filter(k=>e[k]!==undefined).map(k=>[k,e[k]]))]))
    fs.writeFileSync(file+'.tmp',JSON.stringify(out),{mode:0o600}); fs.renameSync(file+'.tmp',file)
  }

  async function memoryPost(path,body) {
    const r=await fetcher(env.MEMORY_URL+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+env.DOCTOR_MEMORY_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body)})
    const data=await r.json().catch(()=>({}))
    if(!r.ok) throw Object.assign(Error(data.error||'memory_'+r.status),{code:data.error})
    return data
  }

  // Confirmed instructions -> follow-up job (which also saves them as a doctor
  // note), or just the note when no follow-up date was given.
  async function record(e,result) {
    const dueAt=result.followupDueAt && Date.parse(result.followupDueAt)>now() ? new Date(result.followupDueAt).toISOString()
      : result.followupInDays ? dueAfter(result.followupInDays,Date.parse(e.startsAt)||now()) : null
    e.followup={status:'not_scheduled',...(dueAt?{dueAt}:{})}
    if(!e.patientId || !env.MEMORY_URL || !env.DOCTOR_MEMORY_TOKEN) { e.followup.reason='memory_not_configured'; return }
    try {
      if(dueAt) {
        const job=await memoryPost('/v1/followups',{patientId:e.patientId,encounterId:e.intakeId,instructions:e.instructions,dueAt,language:e.language})
        e.followup={status:'scheduled',id:job.id,dueAt:job.dueAt}
      } else {
        await memoryPost('/v1/doctor-notes',{patientId:e.patientId,encounterId:e.intakeId,text:'Post-visit instructions (doctor confirmed): '+e.instructions,requestKey:'debrief-'+(e.executionId||e.intakeId)})
        e.followup.reason='no_followup_date'
      }
    } catch(err) { e.followup.reason=err.code||'memory_unavailable'; log.error('[voice] debrief not saved',e.intakeId,err.message) }
  }

  async function settle(e,result) {
    if(result.state==='failed') Object.assign(e,{status:'failed',error:result.error})
    else if(result.state==='complete') {
      if(!result.confirmed || !result.instructions) Object.assign(e,{status:'needs_review',error:'doctor_review_required'})
      else { Object.assign(e,{status:'complete',instructions:result.instructions}); await record(e,result) }
      log.log('[voice] debrief',e.status,e.intakeId,e.followup?.status||'')
    }
    if(result.state!=='pending') save()
  }

  function refresh(e) {
    if(!live || e.status!=='pending' || !e.executionId) return Promise.resolve()
    if(e.checking) return e.checking
    if(now()-(e.checkedAt||0)<15000) return Promise.resolve()
    e.checking=(async()=>{
      try { await settle(e,interpretDebrief(await bolna.getExecution(e.executionId))) }
      catch(err) { log.error('[voice] debrief check failed',err.message) }
      finally { e.checkedAt=now(); e.checking=null }
    })()
    return e.checking
  }

  function place(key,input) {
    let e=entries.get(key)
    if(e) return e.uncertain ? Promise.reject(Object.assign(Error('debrief_status_unknown'),{uncertain:true})) : e.call
    e={...input,status:'pending'}
    entries.set(key,e)
    if(!live) {
      log.log('[voice] simulated debrief',key)
      e.call=Promise.resolve({status:'simulated',mode:'mock'})
      // The simulated doctor gives clearly labelled sample instructions.
      setTimeout(()=>settle(e,{state:'complete',confirmed:true,followupInDays:7,
        instructions:'Simulated debrief (not real medical advice): follow what the doctor told you at the visit, and contact the clinic if things get worse. Next follow-up in 7 days.'}),mockDelayMs).unref?.()
      save()
      return e.call
    }
    e.call=bolna.placeCall({agentId:env.BOLNA_DEBRIEF_AGENT_ID,to:live.doctorPhone,from:live.fromNumber,
      userData:{booking_id:key,patient_name:e.patientName||'the patient',
        patient_language:LANGUAGE_NAMES[e.language]||e.language,brief:e.brief}})
      .then(id=>{ e.executionId=id; delete e.brief; save(); log.log('[voice] debrief call queued',key); return {status:'queued',mode:'live'} },
        err=>{
          if(!err.uncertain) entries.delete(key)
          else { e.uncertain=true; e.status='failed'; e.error='dial_status_unknown'; save() }
          log.error('[voice] debrief call not started',key,err.message,err.detail||'')
          throw err
        })
    e.call.catch(()=>{})
    return e.call
  }

  app.post('/debriefs',async(req,res)=>{
    const {bookingId,intakeId,patientId,patientName,doctor,startsAt,language,brief,concern}=req.body||{}
    if(!validId(bookingId) || !validId(intakeId) || (patientId!=null && !validId(patientId)) || typeof brief!=='string' || !brief.trim() || brief.length>1000 ||
      !optText(patientName,60) || !optText(doctor,100) || !optText(startsAt,40) || !optText(concern,1000) || !LANGUAGE_NAMES[language])
      return res.status(400).json({error:'invalid_input'})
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
    start() { timer=setInterval(()=>{ for(const e of entries.values()) refresh(e) },30000); timer.unref() },
    stop() { clearInterval(timer) },
  }
}
module.exports={debriefs,dueAfter}
