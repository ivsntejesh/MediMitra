import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {Readable} from 'node:stream'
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
