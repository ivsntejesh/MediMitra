export function memoryClient({url=process.env.MEMORY_URL,token=process.env.MEMORY_TOKEN,patientId=process.env.MEMORY_PATIENT_ID}={}) {
  if(!url || !token || !patientId) throw Error('Memory client requires URL, token and patient ID')
  async function call(path,data,bearer=token) {
    const response=await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},
      body:JSON.stringify({...data,patientId}),signal:AbortSignal.timeout(5000),redirect:'error'})
    if(!response.ok) throw Error('Memory service unavailable or access denied')
    return response.json()
  }
  return {setLanguage:language=>call('/v1/patient-language',{language}),forPatient:id=>memoryClient({url,token,patientId:id}),context:()=>call('/v1/context',{}),
    update:(encounterId,text,requestKey)=>call('/v1/updates',{encounterId,text,requestKey}),
    doctorContext:doctorToken=>call('/v1/doctor-context',{},doctorToken),
    doctorNote:(encounterId,text,requestKey,doctorToken)=>call('/v1/doctor-notes',{encounterId,text,requestKey},doctorToken)}
}
