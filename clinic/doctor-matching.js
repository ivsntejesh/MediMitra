import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const doctors=[
  {id:'dr-ortho-1',name:'Dr Asha Rao',specialty:'Orthopedics',area:'musculoskeletal',feeInr:700,languages:['en','kn','hi'],city:'Bengaluru',modes:['video','in_person']},
  {id:'dr-ortho-2',name:'Dr Ravi Shah',specialty:'Orthopedics',area:'musculoskeletal',feeInr:900,languages:['en','hi'],city:'Bengaluru',modes:['video','in_person']},
  {id:'dr-physio-1',name:'Dr Meera Iyer',specialty:'Physical Medicine and Rehabilitation',area:'musculoskeletal',feeInr:650,languages:['en','kn'],city:'Bengaluru',modes:['video']},
  {id:'dr-ortho-3',name:'Dr Arjun Das',specialty:'Orthopedics',area:'musculoskeletal',feeInr:1200,languages:['en','hi'],city:'Mysuru',modes:['video','in_person']},
  {id:'dr-gp-1',name:'Dr Nisha Kumar',specialty:'General Medicine',area:'primary_care',feeInr:450,languages:['en','kn','hi'],city:'Bengaluru',modes:['video','in_person']},
  {id:'dr-skin-1',name:'Dr Sana Ali',specialty:'Dermatology',area:'dermatology',feeInr:800,languages:['en','hi'],city:'Bengaluru',modes:['video','in_person']},
  {id:'dr-mind-1',name:'Dr Kavya Sen',specialty:'Psychiatry',area:'mental_health',feeInr:1000,languages:['en','kn'],city:'Bengaluru',modes:['video','in_person']}
]
const rules=[
  ['musculoskeletal',/\b(knee|joint|back pain|ankle|shoulder|bone|hip pain|wrist)\b/i],
  ['dermatology',/\b(rash|skin|acne|eczema)\b/i],
  ['mental_health',/\b(anxiety|depression|mental health|panic)\b/i]
]
const urgent=/\b(chest pain|cannot breathe|can.t breathe|difficulty breathing|stroke|suicid\w*|overdose|severe bleeding|unconscious)\b/i
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}
export const matchSchema={type:'object',properties:{
  concern:{type:'string',description:'Brief patient-described concern, without identifying details.'},
  language:{type:'string',enum:['en','kn','hi']},
  maxFeeInr:{type:'integer',minimum:1,maximum:100000},
  mode:{type:'string',enum:['video','in_person']},
  city:{type:'string',description:'Required for in-person visits.'}
},required:['concern','language'],additionalProperties:false}
export const availabilitySchema={type:'object',properties:{shortlistToken:{type:'string'}},
  required:['shortlistToken'],additionalProperties:false}
export const matchingTools=[
  {name:'match_doctors',description:'Rank up to three mock doctors from a patient-described concern and preferences. Does not check calendars.',inputSchema:matchSchema},
  {name:'check_doctor_availability',description:'Check mock calendars only for the doctors in a returned shortlist token.',inputSchema:availabilitySchema}
]
export function createDoctorMatcher({now=Date.now,secret=randomBytes(32),calendar}={}) {
  const start=now()
  const slots=new Map(doctors.map((d,i)=>[d.id,[1,2,3].map((day)=>({
    slotId:d.id+'-s'+day,startsAt:new Date(Math.ceil(start/3600000)*3600000+(day*24+i)*3600000).toISOString()
  }))]))
  const readCalendar=calendar??(async ids=>Object.fromEntries(ids.map(id=>[id,(slots.get(id)??[]).filter(s=>Date.parse(s.startsAt)>now())])))
  const sign=payload=>createHmac('sha256',secret).update(payload).digest('base64url')
  function issue(actorId,ids) {
    const payload=Buffer.from(JSON.stringify({actorId,ids,exp:now()+10*60000})).toString('base64url')
    return payload+'.'+sign(payload)
  }
  function decode(token,actorId) {
    if(typeof token!=='string' || token.length>2000) fail(400,'invalid_shortlist')
    const [payload,sig,...extra]=token.split('.')
    if(!payload || !sig || extra.length || Buffer.byteLength(sig)!==Buffer.byteLength(sign(payload)) ||
      !timingSafeEqual(Buffer.from(sig),Buffer.from(sign(payload)))) fail(400,'invalid_shortlist')
    let data
    try { data=JSON.parse(Buffer.from(payload,'base64url').toString()) } catch { fail(400,'invalid_shortlist') }
    if(data.actorId!==actorId || data.exp<=now() || !Array.isArray(data.ids) || data.ids.length>3 ||
      data.ids.some(id=>!doctors.some(d=>d.id===id))) fail(400,'expired_or_invalid_shortlist')
    return data.ids
  }
  function match(actorId,input) {
    if(!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(k=>!Object.hasOwn(matchSchema.properties,k))) fail(400,'invalid_input')
    const {concern,language,maxFeeInr,mode,city}=input
    if(typeof concern!=='string' || !concern.trim() || concern.length>1000 ||
      !['en','kn','hi'].includes(language) || (maxFeeInr!==undefined && (!Number.isInteger(maxFeeInr) || maxFeeInr<1 || maxFeeInr>100000)) ||
      (mode!==undefined && !['video','in_person'].includes(mode)) ||
      (city!==undefined && (typeof city!=='string' || city.length>80))) fail(400,'invalid_input')
    if(urgent.test(concern)) return {status:'urgent_review',message:'Pause routine booking. Seek immediate local emergency help for potentially urgent symptoms.'}
    if(mode==='in_person' && !city?.trim()) return {status:'needs_clarification',question:'Which city for an in-person visit?'}
    const area=rules.find(([,pattern])=>pattern.test(concern))?.[0]??'primary_care'
    const ranked=doctors.filter(d=>d.area===area && d.languages.includes(language) &&
      (maxFeeInr===undefined || d.feeInr<=maxFeeInr) && (!mode || d.modes.includes(mode)) &&
      (mode!=='in_person' || d.city.toLowerCase()===city.trim().toLowerCase()))
      .sort((a,b)=>(Number(b.specialty==='Orthopedics')-Number(a.specialty==='Orthopedics')) || a.feeInr-b.feeInr || a.id.localeCompare(b.id)).slice(0,3)
    if(!ranked.length) return {status:'no_matches',area,message:'No mock doctors meet these constraints. Ask which preference can change.'}
    return {status:'matched',area,doctors:ranked.map(d=>({...d,reason:'Care area and stated preferences match; specialty priority, then fee.'})),
      shortlistToken:issue(actorId,ranked.map(d=>d.id))}
  }
  async function availability(actorId,input) {
    if(!input || Object.keys(input).some(k=>k!=='shortlistToken')) fail(400,'invalid_input')
    const ids=decode(input.shortlistToken,actorId)
    const results=await readCalendar(ids)
    return {status:'availability',doctors:ids.map(id=>({doctorId:id,name:doctors.find(d=>d.id===id).name,
      slots:(results[id]??[]).filter(s=>Date.parse(s.startsAt)>now())}))}
  }
  return {match,availability,shortlist:decode}
}
