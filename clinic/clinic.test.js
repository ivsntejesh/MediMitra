import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {Readable} from 'node:stream'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {clinic} from './clinic.js'
const input={"intakeId":"i1","slotId":"s1","language":"en","summary":"Right knee pain since Saturday, worse on stairs.","unknowns":["Medicines"]}
async function listen(t,handler){
 if(!process.env.HTTP_TEST){
   const base='http://test-'+Math.random()
   const original=global.fetch
   t.after(()=>{global.fetch=original})
   global.fetch=async(url,options={})=>{
     if(!url.startsWith(base))return original(url,options)
     const req=Readable.from([Buffer.from(options.body||'')])
     req.headers=Object.fromEntries(new Headers(options.headers))
     req.method=options.method||'GET'
     req.url=url.slice(base.length)
     let status,response
     await handler(req,{writeHead(code){status=code},end(body){response=new Response(body,{status})}})
     return response
   }
   return base
 }
 const server=createServer(handler)
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 t.after(()=>server.close())
 return 'http://127.0.0.1:'+server.address().port
}
for(const mode of ['mock','live']) test('reservation and briefing '+mode,async t=>{
 let timer,delay,calls=0
 const voice=await listen(t,async(req,res)=>{
   let body=''
   for await(const c of req)body+=c
   const data=JSON.parse(body)
   assert.equal(req.url,'/briefings')
   assert.match(data.brief,/Right knee.*Medicines/)
   calls++
   res.writeHead(calls===1?503:202)
   res.end(JSON.stringify({bookingId:data.bookingId,status:mode==='mock'?'simulated':'queued',mode}))
 })
 const now=()=>Date.parse('2026-12-19T15:00:00+05:30')
 const url=await listen(t,clinic({voice,now,schedule:(fn,d)=>{timer=fn;delay=d}}))
 const post=(x,path='/bookings')=>fetch(url+path,{method:'POST',body:JSON.stringify(x)})
 const get=async path=>(await fetch(url+path)).json()
 assert.deepEqual(await get('/health'),{ok:true})
 assert.equal((await get('/slots?language=en')).slots.length,2)
 assert.equal((await get('/slots?language=kn')).slots.length,2)
 assert.equal((await get('/slots?language=hi')).slots.length,0)
 assert.equal((await post({})).status,400)
 assert.equal((await post({...input,slotId:'missing'})).status,404)
 const results=await Promise.all([post(input),post(input)])
 assert.deepEqual(results.map(x=>x.status).sort(),[200,201])
 const b=await results[0].json()
 assert.deepEqual(await results[1].json(),b)
 assert.equal((await post({...input,intakeId:'i2'})).status,409)
 assert.equal((await post({...input,intakeId:'i2',language:'kn'})).status,409)
 assert.equal((await post({...input,language:'kn'})).status,409)
 assert.equal((await get('/slots')).slots.length,1)
 assert.equal((await get('/slots?language=kn')).slots.length,1)
 assert.equal(delay,1200000)
 const path='/bookings/'+b.bookingId+'/brief'
 assert.equal((await post({},path)).status,503)
 assert.equal((await get('/bookings')).bookings[0].state,'failed')
 await Promise.all([post({},path),post({},path),timer()])
 await timer()
 assert.equal(calls,2)
 assert.equal((await get('/bookings')).bookings[0].state,mode==='mock'?'simulated':'queued')
})

test('a near-term Kannada visit triggers an immediate briefing only once',async t=>{
 const calls=[]
 const voice=await listen(t,async(req,res)=>{
   let body=''
   for await(const chunk of req)body+=chunk
   const data=JSON.parse(body)
   calls.push(data)
   res.writeHead(202)
   res.end(JSON.stringify({bookingId:data.bookingId,status:'simulated',mode:'mock'}))
 })
 let timer,delay
 const now=()=>Date.parse('2026-12-19T15:00:00+05:30')
 const slots=[{slotId:'s1',doctor:'Dr A',language:'kn',startsAt:'2026-12-19T15:05:00+05:30'}]
 const url=await listen(t,clinic({voice,now,slots,schedule:(fn,d)=>{timer=fn;delay=d}}))
 const response=await fetch(url+'/bookings',{method:'POST',body:JSON.stringify({...input,language:'kn'})})
 assert.equal(response.status,201)
 const booking=await response.json()
 assert.equal(delay,0)
 await Promise.all([timer(),fetch(url+'/bookings/'+booking.bookingId+'/brief',{method:'POST'})])
 assert.equal(calls.length,1)
 assert.equal(calls[0].bookingId,booking.bookingId)
 assert.match(calls[0].brief,/Kannada.*Right knee/)
 const {bookings}=await fetch(url+'/bookings').then(r=>r.json())
 assert.equal(bookings[0].language,'kn')
 assert.equal(bookings[0].state,'simulated')
})

test('restart restores appointment timers, and a racing doctor action sends one debrief',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'clinic-visit-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const env={CLINIC_VISITS_FILE:join(dir,'visits.json'),DOCTOR_CALL_SECRET:'test-secret',DEBRIEF_AFTER_MINUTES:'20'}
 const calls=[]
 const voice=await listen(t,async(req,res)=>{
   let raw=''
   for await(const c of req)raw+=c
   const body=JSON.parse(raw)
   calls.push({path:req.url,body,auth:req.headers.authorization})
   res.writeHead(202)
   res.end(JSON.stringify({bookingId:body.bookingId,status:'simulated',mode:'mock'}))
 })
 let clock=Date.parse('2026-12-19T15:00:00+05:30')
 const memory={forPatient(patient){
   assert.equal(patient,'patient-1')
   return {doctorContext:async token=>{if(token!=='doc') throw Error()}}
 }}
 const restart=async()=>{
   const timers=[]
   const url=await listen(t,clinic({env,voice,memory,now:()=>clock,schedule:(run,ms)=>{timers.push({ms,run})}}))
   return {timers:timers.sort((a,b)=>a.ms-b.ms),url}
 }
 const first=await restart()
 const response=await fetch(first.url+'/bookings',{method:'POST',body:JSON.stringify({...input,patientId:'patient-1',summary:'A'.repeat(1000)})})
 const {bookingId}=await response.json()
 assert.deepEqual(first.timers.map(r=>r.ms).sort((a,b)=>a-b),[20*60000,50*60000])
 clock+=60000
 const {url,timers}=await restart()
 assert.deepEqual(timers.map(r=>r.ms),[19*60000,49*60000])
 const trigger=auth=>fetch(url+'/bookings/'+bookingId+'/debrief',{method:'POST',headers:auth?{authorization:'Bearer '+auth}:{}})
 assert.equal((await trigger()).status,401)
 assert.equal((await trigger('wrong')).status,403)
 assert.equal(calls.length,0)
 clock+=timers[0].ms
 await timers[0].run()
 clock+=30*60000
 await Promise.all([timers[1].run(),trigger('doc'),trigger('doc')])
 assert.deepEqual(calls.map(c=>c.path),['/briefings','/debriefs'])
 for(const {body,auth} of calls){
   assert.equal(body.brief.length,1000)
   assert.equal(auth,'Bearer test-secret')
   assert.equal(body.patientId,'patient-1')
   assert.equal(body.bookingId,bookingId)
 }
 assert.equal((await restart()).timers.length,0)
})

test('an early manual finish suppresses both later timers',async t=>{
 const timers=[],calls=[]
 const voice=await listen(t,async(req,res)=>{
   let raw=''
   for await(const c of req)raw+=c
   calls.push(req.url)
   res.writeHead(202)
   res.end(JSON.stringify({bookingId:JSON.parse(raw).bookingId,status:'queued',mode:'live'}))
 })
 const memory={doctorContext:async()=>({})}
 const url=await listen(t,clinic({voice,memory,schedule:run=>{timers.push(run)}}))
 const {bookingId}=await (await fetch(url+'/bookings',{method:'POST',body:JSON.stringify(input)})).json()
 const done=await fetch(url+'/bookings/'+bookingId+'/debrief',{method:'POST',headers:{Authorization:'Bearer doc'}})
 assert.equal(done.status,200)
 for(const run of timers) await run()
 assert.deepEqual(calls,['/debriefs'])
})
