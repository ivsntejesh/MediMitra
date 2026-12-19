'use strict'
const {readFileSync}=require('node:fs')

// Recipient enrollment is maintained privately by the operator after consent.
function followupWorker({env,fetcher=fetch,bolna,log=console}) {
  let timer, busy=false
  async function tick() {
    if (busy || env.FOLLOWUPS_ENABLED !== '1') return
    busy=true
    try {
      if (!env.MEMORY_URL || !env.MEMORY_TOKEN || !env.FOLLOWUP_RECIPIENTS_FILE) return
      const recipients=JSON.parse(readFileSync(env.FOLLOWUP_RECIPIENTS_FILE,'utf8'))
      async function post(path,body) {
        const response=await fetcher(env.MEMORY_URL+path,{method:'POST',redirect:'error',
          headers:{Authorization:'Bearer '+env.MEMORY_TOKEN,'Content-Type':'application/json'},
          body:JSON.stringify(body),signal:AbortSignal.timeout(5000)})
        if (!response.ok) throw Error('followup_service_unavailable')
        return response.json()
      }
      const {jobs}=await post('/v1/followups/due',{})
      for (const job of jobs) {
        const recipient=recipients[job.patientId]
        if (!recipient || recipient.consent !== true || !/^\+[1-9]\d{7,14}$/.test(recipient.phone || '')) continue
        try { await post('/v1/followups/status',{id:job.id,status:'dispatching'}) }
        catch { continue }
        let status='queued'
        try {
          if (env.VOICE_MODE === 'live') {
            await bolna.placeCall({agentId:env.BOLNA_FOLLOWUP_AGENT_ID,to:recipient.phone,
              from:env.BOLNA_FROM_NUMBER,language:job.language,
              userData:{followup_id:job.id,patient_id:job.patientId,encounter_id:job.encounterId,
                language:job.language,instructions:job.instructions}})
          } else status='unknown'
        } catch (err) { status=err.uncertain?'unknown':'failed' }
        await post('/v1/followups/status',{id:job.id,status})
      }
    } catch { log.error('[voice] followup worker unavailable') }
    finally { busy=false }
  }
  return {tick,start() {
    if (env.FOLLOWUPS_ENABLED !== '1') return
    if (env.VOICE_MODE === 'live' && !env.BOLNA_FOLLOWUP_AGENT_ID) throw Error('BOLNA_FOLLOWUP_AGENT_ID required')
    timer=setInterval(tick,30000)
    timer.unref()
    void tick()
  },stop(){clearInterval(timer)}}
}
module.exports={followupWorker}
