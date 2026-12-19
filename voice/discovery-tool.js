'use strict';
const {createHash,timingSafeEqual}=require('node:crypto');
const digest=x=>createHash('sha256').update(x).digest();
module.exports=function discoveryTool(app,{env,fetcher=fetch}) {
  app.post('/tools/discover-doctors',async(req,res)=>{
    if(!env.VOICE_TOOLS_SECRET || !timingSafeEqual(digest(req.headers.authorization||''),digest('Bearer '+env.VOICE_TOOLS_SECRET)))
      return res.status(401).json({error:'unauthorized'});
    if(!env.MEMORY_URL || !env.MEMORY_TOKEN) return res.status(503).json({error:'discovery_unavailable'});
    try {
      const r=await fetcher(env.MEMORY_URL+'/v1/doctor-discovery',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(105000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.MEMORY_TOKEN},
        body:JSON.stringify(req.body)
      });
      return res.status(r.status).json(await r.json());
    } catch { return res.status(503).json({error:'discovery_unavailable'}); }
  });
};
