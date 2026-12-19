import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { oauthClient, tokenPath } from './calendar-client.js'

const state=randomBytes(32).toString('hex')
let oauth,codeVerifier
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1')
  if(url.pathname!=='/oauth2callback' || url.searchParams.get('state')!==state){
    res.writeHead(400).end('Invalid authorization response')
    return
  }
  try {
    const code=url.searchParams.get('code')
    if(!code) throw new Error('Authorization was not granted')
    const {tokens}=await oauth.getToken({code,codeVerifier})
    if(!tokens.refresh_token) throw new Error('No refresh token returned; please authorize again')
    writeFileSync(tokenPath(),JSON.stringify(tokens),{mode:0o600})
    res.end('MediMitra Calendar authorization complete. You can close this tab.')
    console.log('Calendar authorization saved locally.')
  } catch(error){
    res.writeHead(400).end('Calendar authorization failed. See the terminal.')
    console.error(error.message)
    process.exitCode=1
  } finally { server.close() }
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
oauth=oauthClient(`http://127.0.0.1:${server.address().port}/oauth2callback`)
const verifier=await oauth.generateCodeVerifierAsync()
codeVerifier=verifier.codeVerifier
console.log('Open this URL to authorize MediMitra Calendar:')
console.log(oauth.generateAuthUrl({
  access_type:'offline',prompt:'consent',state,code_challenge:verifier.codeChallenge,code_challenge_method:'S256',
  scope:['https://www.googleapis.com/auth/calendar.events']
}))
