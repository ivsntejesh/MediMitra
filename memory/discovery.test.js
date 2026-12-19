import test from 'node:test'
import assert from 'node:assert/strict'
import {createMemoryServer,demoCredentials} from './server.js'

test('discovery MCP and HTTP are role restricted and share the adapter',async()=>{
  let calls=0
  const svc=createMemoryServer({path:':memory:',credentials:demoCredentials,discovery:{
    search:async args=>{calls++;return {status:'discovery_only',doctors:[],query:args}}
  }})
  await new Promise(r=>svc.server.listen(0,'127.0.0.1',r))
  const base='http://127.0.0.1:'+svc.server.address().port
  const post=(path,token,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)})
  const input={city:'Bangalore',specialty:'Orthopedist'}
  try {
    const rpc=await (await post('/mcp','demo-voice-token',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'discover_doctors',arguments:input}})).json()
    assert.equal(JSON.parse(rpc.result.content[0].text).status,'discovery_only')
    assert.equal((await post('/v1/doctor-discovery','demo-intake-token',input)).status,200)
    assert.equal((await post('/v1/doctor-discovery','demo-doctor-token',input)).status,403)
    assert.equal(calls,2)
  } finally { await new Promise(r=>svc.server.close(r));svc.close() }
})
