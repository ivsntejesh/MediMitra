// Forward the caller's credential so the shared service enforces its role and
// patient scope. The clinic never substitutes an intake token for a doctor.
export function matchedProxy(req,res,{url,patientId}) {
  const reply=(status,data)=>{
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(JSON.stringify(data))
  }
  return (async()=>{
    if(!url) return reply(503,{error:'matching_unavailable'})
    const auth=req.headers.authorization
    if(!auth?.startsWith('Bearer ')) return reply(401,{error:'unauthorized'})
    const pathname=req.url.split('?')[0]
    const list=pathname==='/matched-bookings/list'
    const record=pathname.match(/^\/matched-bookings\/([\w-]+)\/(context|notes|followup)$/)
    let raw=''
    for await(const chunk of req){raw+=chunk;if(raw.length>16000)return reply(400,{error:'invalid_body'})}
    let input
    try { input=list?{patientId:raw?JSON.parse(raw).patientId??patientId:patientId}:record && !raw?{}:JSON.parse(raw) } catch {return reply(400,{error:'invalid_json'})}
    try {
      const r=await fetch(url+'/v1/matched-bookings'+(list?'/list':record?'/'+record[1]+'/'+record[2]:''),{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json',Authorization:auth},body:JSON.stringify(input)})
      return reply(r.status,await r.json())
    } catch {return reply(503,{error:'matching_unavailable'})}
  })()
}
