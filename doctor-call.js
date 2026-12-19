'use strict'
// Use the same authenticated appointment and dispatch as the doctor workspace.
// No patient data, phone number or provider credential belongs in the command.
const {setTimeout:sleep}=require('node:timers/promises')

async function doctorCall(args,env=process.env,log=console.log) {
  const actions={'--brief':'brief','--status':'debrief-result'}
  const action=Object.hasOwn(actions,args[0])?actions[args[0]]:'debrief'
  const ids=action==='debrief'?args:args.slice(1)
  if(ids.length>1 || (ids.length && !/^[\w][\w-]{0,99}$/.test(ids[0])))
    throw Error('Usage: node doctor-call.js [--brief | --status] [booking-id]')
  const base='http://127.0.0.1:'+Number(env.CLINIC_PORT||3002)
  let token=env.DOCTOR_MEMORY_TOKEN
  async function request(path,body) {
    let r
    try {
      r=await fetch(base+'/'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(18000),
        headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
        body:body && JSON.stringify(body)})
    } catch {throw Error('Clinic unavailable. Check node start-demo.js and CLINIC_PORT.')}
    const data=await r.json()
    if(!r.ok) throw Object.assign(Error(data.error||'Clinic request failed'),{status:r.status})
    return data
  }
  if(!token && (await request('workspace/config')).demo) token='demo-doctor-token'
  if(!token) throw Error('Set DOCTOR_MEMORY_TOKEN for this clinic.')
  let [id]=ids
  if(!id) {
    const lists=await Promise.all(['workspace/legacy','matched-bookings/list'].map(path=>request(path,{})))
    const visits=lists.flatMap(list=>list.bookings)
    if(!visits.length) throw Error('No appointments found. Create or book a visit in the clinic first.')
    if(visits.length!==1) throw Error('Multiple visits. Use the booking ID shown in the doctor workspace.')
    id=visits[0].bookingId
  }
  let path='bookings/'+id+'/'
  let data
  try {data=await request(path+action,{})}
  catch(err) {
    if(err.message!=='booking_missing') throw err
    path='matched-bookings/'+id+'/'
    data=await request(path+action,{})
  }
  log('Booking '+id+' · '+(data.existing?'already ':'')+data.status)
  if(action==='debrief') {
    const deadline=Date.now()+16*60000
    do {
      await sleep(data.mode==='mock'?1000:4000)
      data=await request(path+'debrief-result',{})
    } while(['pending','dispatching','saving'].includes(data.status) && Date.now()<deadline)
    if(data.status!=='complete') throw Error('Outcome '+data.status+' ('+(data.error||'check the dashboard')+').')
    log('Visit outcome saved. Open the appointment in the doctor workspace to review it.')
  }
  if(data.followup?.dueAt) log('Follow-up '+data.followup.status+' · '+data.followup.dueAt)
  return data
}
module.exports={doctorCall}
if(require.main===module) doctorCall(process.argv.slice(2)).catch(err=>{
  console.error(err.message)
  process.exitCode=1
})
