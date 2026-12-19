'use strict'
const {createHash,timingSafeEqual}=require('node:crypto')
const {readFileSync}=require('node:fs')
const {extractions}=require('./bolna')
const hash=value=>createHash('sha256').update(value).digest()

// Bind execution IDs to enrolled encounters in a private operator-managed file.
module.exports=function consultationReport(app,{env,bolna}) {
  app.post('/callbacks/consultation',async(req,res)=>{
    if (!env.DOCTOR_CALLBACK_SECRET || !timingSafeEqual(hash(req.headers.authorization || ''),hash('Bearer '+env.DOCTOR_CALLBACK_SECRET)))
      return res.status(401).json({error:'unauthorized'})
    const executionId=req.body?.executionId
    if (typeof executionId!=='string' || !/^[\w-]{1,100}$/.test(executionId) ||
      !bolna || !env.DOCTOR_EXECUTIONS_FILE || !env.DOCTOR_MEMORY_TOKEN || !env.MEMORY_URL)
      return res.status(400).json({error:'configuration_or_execution_missing'})
    try {
      const binding=JSON.parse(readFileSync(env.DOCTOR_EXECUTIONS_FILE,'utf8'))[executionId]
      if (!binding?.patientId || !binding.encounterId || !binding.doctorId)
        return res.status(403).json({error:'execution_not_linked'})
      const execution=await bolna.getExecution(executionId)
      if (execution.status!=='completed' || execution.answered_by_voice_mail)
        return res.status(409).json({error:'execution_incomplete'})
      const fields=extractions(execution.extracted_data)
      const instructions=typeof fields.instructions==='string'?fields.instructions.trim():''
      const dueAt=fields.followup_due_at
      if (!instructions || !dueAt || !fields.language || !/^(true|yes)$/i.test(String(fields.doctor_confirmed)))
        return res.status(422).json({error:'doctor_review_required'})
      const response=await fetch(env.MEMORY_URL+'/v1/followups',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{Authorization:'Bearer '+env.DOCTOR_MEMORY_TOKEN,'Content-Type':'application/json'},
        body:JSON.stringify({patientId:binding.patientId,encounterId:binding.encounterId,
          instructions,dueAt,language:fields.language})})
      return res.status(response.status).json(await response.json())
    } catch { return res.status(503).json({error:'consultation_unavailable'}) }
  })
}
