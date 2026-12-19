'use strict'
const {readFileSync}=require('node:fs')
const {interpretFollowup}=require('./bolna')

// Recipient enrollment is maintained privately by the operator after consent
// (FOLLOWUP_RECIPIENTS_FILE). Without that file, live mode calls only the
// consenting TEST_PATIENT_PHONE, like every other live call.
// contextFor(patientId, encounterId) gives the names the Follow-up agent's
// prompt uses ({patient_name}, {doctor_name}, {booking_id}, {concern}).
function followupWorker({env,fetcher=fetch,bolna,log=console,contextFor=()=>null}) {
  let timer, busy=false
  const calls=new Map() // job id -> {executionId, job}; checked until the call ends
  const live=env.VOICE_MODE==='live'
  function recipientFor(patientId) {
    if (env.FOLLOWUP_RECIPIENTS_FILE) return JSON.parse(readFileSync(env.FOLLOWUP_RECIPIENTS_FILE,'utf8'))[patientId]
    if (live) return env.TEST_PATIENT_PHONE ? {phone:env.TEST_PATIENT_PHONE,consent:true} : null
    return {phone:'+910000000000',consent:true} // mock: nothing is dialled
  }
  async function post(path,body) {
    const response=await fetcher(env.MEMORY_URL+path,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+env.MEMORY_TOKEN,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)})
    if (!response.ok) throw Error('followup_service_unavailable')
    return response.json()
  }

  // The patient's reply goes on the same encounter. Warning signs are flagged
  // for a clinician; the agent has already told the patient to seek care.
  async function checkCalls() {
    for (const [id,c] of calls) {
      let r
      try { r=interpretFollowup(await bolna.getExecution(c.executionId)) } catch { continue }
      if (r.state==='pending') continue
      calls.delete(id)
      if (r.state==='failed') { log.log('[voice] follow-up call not completed',id,r.error); continue }
      const lines=[`Follow-up call about the doctor's instructions. Understood: ${r.understood.replace('_',' ')}.`]
      if (r.questions.length) lines.push('Questions for the doctor: '+r.questions.join(' '))
      if (r.warningSigns) lines.push('CLINICIAN REVIEW NEEDED: patient reported warning signs'+(r.warningDetails?': '+r.warningDetails:'')+'. Told to seek urgent care.')
      if (r.warningSigns) log.error('[voice] ESCALATE follow-up warning signs',c.job.patientId,c.job.encounterId)
      try {
        await post('/v1/updates',{patientId:c.job.patientId,encounterId:c.job.encounterId,text:lines.join(' '),requestKey:'followup-call-'+id})
        log.log('[voice] follow-up reply saved',id)
      } catch { calls.set(id,c); log.error('[voice] follow-up reply not saved yet',id) }
    }
  }

  async function tick() {
    if (busy || env.FOLLOWUPS_ENABLED !== '1') return
    busy=true
    try {
      if (!env.MEMORY_URL || !env.MEMORY_TOKEN) return
      if (live) await checkCalls()
      const {jobs}=await post('/v1/followups/due',{})
      for (const job of jobs) {
        const recipient=recipientFor(job.patientId)
        if (!recipient || recipient.consent !== true || !/^\+[1-9]\d{7,14}$/.test(recipient.phone || '')) continue
        try { await post('/v1/followups/status',{id:job.id,status:'dispatching'}) }
        catch { continue }
        let status='queued'
        try {
          if (live) {
            const ctx=contextFor(job.patientId,job.encounterId) || {}
            const executionId=await bolna.placeCall({agentId:env.BOLNA_FOLLOWUP_AGENT_ID,to:recipient.phone,
              from:env.BOLNA_FROM_NUMBER,language:job.language,
              userData:{followup_id:job.id,patient_id:job.patientId,encounter_id:job.encounterId,
                language:job.language,instructions:job.instructions,
                patient_name:ctx.patientName||'the patient',
                doctor_name:String(ctx.doctor||'').replace(/^dr\.?\s+/i,'') || 'your doctor',
                booking_id:ctx.bookingId||job.encounterId,
                concern:ctx.concern||'your recent visit'}})
            calls.set(job.id,{executionId,job})
          } else {
            // Mock mode: no phone rings. Record that the check-in ran so the
            // doctor page shows the loop end to end.
            await post('/v1/updates',{patientId:job.patientId,encounterId:job.encounterId,
              text:'Simulated follow-up check-in call (mock mode, no phone rang). No patient answers were recorded.',
              requestKey:'followup-call-'+job.id}).catch(()=>{})
            log.log('[voice] simulated follow-up call',job.id)
          }
        } catch (err) { status=err.uncertain?'unknown':'failed' }
        await post('/v1/followups/status',{id:job.id,status})
      }
    } catch { log.error('[voice] followup worker unavailable') }
    finally { busy=false }
  }
  return {tick,start() {
    if (env.FOLLOWUPS_ENABLED !== '1') return
    if (live && !env.BOLNA_FOLLOWUP_AGENT_ID) throw Error('BOLNA_FOLLOWUP_AGENT_ID required')
    timer=setInterval(tick,Number(env.FOLLOWUP_POLL_MS)||30000)
    timer.unref()
    void tick()
  },stop(){clearInterval(timer)}}
}
module.exports={followupWorker}
