'use strict'
const {createHash,timingSafeEqual}=require('node:crypto')
const digest=x=>createHash('sha256').update(x).digest()
module.exports=function bookMatched(app,resolvePatient){
  app.post('/tools/book-doctor',async(req,res)=>{
    const secret=process.env.VOICE_TOOLS_SECRET
    if(!secret || !timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+secret)))
      return res.status(401).json({error:'unauthorized'})
    const {CLINIC_URL,MEMORY_TOKEN,MEMORY_PATIENT_ID}=process.env
    if(!CLINIC_URL || !MEMORY_TOKEN || !MEMORY_PATIENT_ID) return res.status(503).json({error:'booking_unavailable'})
    const {intakeId,doctorId,slotId,shortlistToken,confirmed}=req.body||{}
    if(typeof intakeId!=='string' || typeof slotId!=='string') return res.status(400).json({error:'invalid_booking'})
    // Stable across retries of the same selection. Intake ID must be supplied
    // by the trusted call integration, never inferred from patient speech.
    const patientId=resolvePatient(intakeId) || (process.env.ALLOW_DEMO_PATIENT_FALLBACK==='1' ? MEMORY_PATIENT_ID : null)
    if(!patientId) return res.status(400).json({error:'unknown_intake'})
    const requestKey='book-'+digest(intakeId+'\\n'+slotId).toString('hex')
    try {
      const r=await fetch(CLINIC_URL+'/matched-bookings',{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+MEMORY_TOKEN},
        body:JSON.stringify({patientId,intakeId,doctorId,slotId,shortlistToken,requestKey,
          confirmed:confirmed===true || confirmed==='true'})})
      return res.status(r.status).json(await r.json())
    } catch {return res.status(503).json({error:'booking_unavailable_retry_same_selection'})}
  })
}
