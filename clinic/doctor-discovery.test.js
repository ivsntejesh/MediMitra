import test from 'node:test'
import assert from 'node:assert/strict'
import {createDoctorDiscovery} from './doctor-discovery.js'

const input={city:'Bangalore',specialty:'Orthopedist',maxFeeInr:900}
test('opt-in only and rejects patient text or unbounded input',async()=>{
  const d=createDoctorDiscovery({enabled:false,token:'test'})
  await assert.rejects(d.search(input),{code:'discovery_not_configured'})
  await assert.rejects(d.search({...input,concern:'private text'}),{code:'invalid_discovery_input'})
})
test('bounded provider request, filters and caches unverified results',async()=>{
  let calls=0
  const d=createDoctorDiscovery({enabled:true,token:'test',now:()=>1700000000000,fetcher:async(url,opts)=>{
    calls++
    assert.match(url,/maxTotalChargeUsd=0.10/)
    assert.deepEqual(JSON.parse(opts.body),{cities:['Bangalore'],specialities:['Orthopedist'],maxItems:20,includePhone:false,includeDetails:false})
    return {ok:true,json:async()=>[
      {name:'Dr Example',speciality:'Orthopedist',clinicCity:'Bangalore',consultationFee:'₹ 800',url:'https://www.practo.com/doctor/example'},
      {name:'Too expensive',speciality:'Orthopedist',clinicCity:'Bangalore',consultationFee:1200,url:'https://www.practo.com/doctor/expensive'},
      {name:'Unknown fee',speciality:'Orthopedist',clinicCity:'Bangalore',url:'https://www.practo.com/doctor/unknown'},
      {name:'Unsafe',speciality:'Orthopedist',clinicCity:'Bangalore',consultationFee:500,url:'https://evil.example/doctor'}
    ]}
  }})
  const result=await d.search(input)
  assert.equal(result.doctors.length,1)
  assert.equal(result.doctors[0].bookable,false)
  assert.equal(result.doctors[0].feeInr,800)
  assert.deepEqual(await d.search(input),result)
  assert.equal(calls,1)
})
test('provider failure is not an empty result',async()=>{
  const d=createDoctorDiscovery({enabled:true,token:'test',fetcher:async()=>({ok:false})})
  await assert.rejects(d.search(input),{code:'discovery_provider_unavailable'})
})
