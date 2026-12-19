'use strict';
const {createHash,timingSafeEqual}=require('node:crypto');
const digest=x=>createHash('sha256').update(x).digest();
module.exports=function matchingTools(app){
  for(const [route,upstream] of [['match-doctors','doctor-match'],['check-availability','doctor-availability']]){
    app.post('/tools/'+route,async(req,res)=>{
      const secret=process.env.VOICE_TOOLS_SECRET;
      const supplied=req.headers.authorization||'';
      if(!secret || !timingSafeEqual(digest(supplied),digest('Bearer '+secret)))
        return res.status(401).json({error:'unauthorized'});
      if(!process.env.MEMORY_URL || !process.env.MEMORY_TOKEN)
        return res.status(503).json({error:'matching_unavailable'});
      try {
        const input={...req.body};
        if(route==='match-doctors'){
          // Bolna custom functions send every configured parameter.
          if(input.maxFeeInr==='0' || input.maxFeeInr===0 || input.maxFeeInr==='' || input.maxFeeInr==null) delete input.maxFeeInr;
          else if(typeof input.maxFeeInr==='string' && /^\d+$/.test(input.maxFeeInr)) input.maxFeeInr=Number(input.maxFeeInr);
          if(input.mode==='any' || input.mode==='') delete input.mode;
          if(input.city==='') delete input.city;
        }
        const response=await fetch(process.env.MEMORY_URL+'/v1/'+upstream,{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.MEMORY_TOKEN},
          body:JSON.stringify(input)
        });
        const data=await response.json();
        return res.status(response.status).json(data);
      } catch { return res.status(503).json({error:'matching_unavailable'}); }
    });
  }
};
