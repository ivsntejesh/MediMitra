// Read-only external discovery. Never feeds the synthetic booking store.
export const specialties=['General Physician','Orthopedist','Dermatologist','Psychiatrist','Cardiologist','Pediatrician']
export const cities=['Bangalore','Mumbai','Pune','Delhi','Hyderabad','Chennai']
export const discoverySchema={type:'object',properties:{
  city:{type:'string',enum:cities},specialty:{type:'string',enum:specialties},
  maxFeeInr:{type:'integer',minimum:1,maximum:100000}
},required:['city','specialty'],additionalProperties:false}
export const discoveryTool={name:'discover_doctors',description:'Search external public listings for up to three unverified doctors. Read-only, may incur Apify charges. Cannot book.',inputSchema:discoverySchema}
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}
const text=(v,n=160)=>typeof v==='string'?v.trim().slice(0,n):''
function sourceUrl(v) {
  try { const u=new URL(v); return u.protocol==='https:' && (u.hostname==='practo.com'||u.hostname==='www.practo.com') ? u.href : '' } catch { return '' }
}
function fee(v) {
  if(typeof v==='number') return Number.isFinite(v)&&v>0?v:null
  if(typeof v!=='string') return null
  const m=v.replace(/,/g,'').match(/^(?:₹|Rs\.?|INR)?\s*(\d+(?:\.\d+)?)\s*$/i)
  return m && Number(m[1])>0?Number(m[1]):null
}
export function createDoctorDiscovery({token=process.env.APIFY_TOKEN,enabled=process.env.DOCTOR_DISCOVERY_ENABLED==='1',fetcher=fetch,now=Date.now}={}) {
  // Limit repeated paid runs and concurrent requests within this single process.
  const cache=new Map(); let running=false
  async function search(input) {
    if(!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(k=>!Object.hasOwn(discoverySchema.properties,k)) ||
      !cities.includes(input.city) || !specialties.includes(input.specialty) ||
      (input.maxFeeInr!==undefined && (!Number.isInteger(input.maxFeeInr)||input.maxFeeInr<1||input.maxFeeInr>100000))) fail(400,'invalid_discovery_input')
    if(!enabled || !token) fail(503,'discovery_not_configured')
    const key=JSON.stringify([input.city,input.specialty,input.maxFeeInr??null])
    const hit=cache.get(key)
    if(hit && now()-hit.at<300000) return hit.result
    if(running) fail(429,'discovery_busy')
    running=true
    try {
      // The Actor receives only a city and specialty. No patient text or identifiers.
      const url='https://api.apify.com/v2/actors/logiover~practo-scraper/run-sync-get-dataset-items?maxTotalChargeUsd=0.10&maxItems=20&limit=20&timeout=90'
      const response=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(100000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({cities:[input.city],specialities:[input.specialty],maxItems:20,includePhone:false,includeDetails:false})})
      if(!response.ok) fail(503,'discovery_provider_unavailable')
      const rows=await response.json()
      if(!Array.isArray(rows)) fail(502,'invalid_discovery_response')
      const seen=new Set(), doctors=[]
      for(const row of rows.slice(0,20)) {
        if(!row || typeof row!=='object') continue
        if(row.recordType && row.recordType!=='doctor') continue
        const reportedCity=text(row.clinicCity||row.city)
        const normalize=v=>v.toLowerCase().replace(/\s+/g,' ').trim()
        if(!reportedCity || normalize(reportedCity)!==normalize(input.city)) continue
        const reportedSpecialty=text(row.specialization||row.speciality||row.specialty)
        if(!reportedSpecialty || normalize(reportedSpecialty)!==normalize(input.specialty)) continue
        const url=sourceUrl(row.profileUrl||row.url)
        const name=text(row.name)
        const feeInr=fee(row.consultationFee)
        if(!url || !name || seen.has(url) || (input.maxFeeInr!==undefined && (feeInr===null || feeInr>input.maxFeeInr))) continue
        seen.add(url)
        doctors.push({name,specialty:reportedSpecialty,requestedCity:input.city,city:reportedCity,
          clinic:text(row.clinicName),feeInr,sourceUrl:url,source:'Practo via Apify',
          verification:'unverified',availability:'not_checked',bookable:false})
      }
      const result={status:'discovery_only',retrievedAt:new Date(now()).toISOString(),doctors:doctors.slice(0,3)}
      if(cache.size>=100) cache.delete(cache.keys().next().value)
      cache.set(key,{at:now(),result})
      return result
    } catch(e) {
      if(e.status) throw e
      fail(503,'discovery_provider_unavailable')
    } finally { running=false }
  }
  return {search}
}
