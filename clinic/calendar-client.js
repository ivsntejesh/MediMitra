import { readFileSync } from 'node:fs'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { OAuth2Client } from 'google-auth-library'

export const credentialPath=()=>process.env.GOOGLE_OAUTH_CREDENTIALS??'.calendar-oauth.json'
export const tokenPath=()=>process.env.GOOGLE_OAUTH_TOKEN??'.calendar-token.json'

export function oauthClient(redirectUri) {
  const config=JSON.parse(readFileSync(credentialPath(),'utf8')).installed
  if(!config) throw new Error('Use Google Desktop app OAuth credentials')
  return new OAuth2Client(config.client_id,config.client_secret,redirectUri)
}

export async function connectCalendarMcp() {
  const oauth=oauthClient()
  const tokens=JSON.parse(readFileSync(tokenPath(),'utf8'))
  oauth.setCredentials(tokens)
  const client=new Client({name:'medimitra-clinic',version:'1.0.0'})
  const transport=new StreamableHTTPClientTransport(new URL('https://calendarmcp.googleapis.com/mcp/v1'),{
    authProvider:{token:async()=>{
      const {token}=await oauth.getAccessToken()
      if(!token) throw new Error('Calendar OAuth token unavailable')
      return token
    }}
  })
  await client.connect(transport)
  const callTool=async(name,args)=>{
    const result=await client.callTool({name,arguments:args})
    if(result.isError || !result.content && !result.structuredContent) throw new Error('Calendar MCP tool failed')
    if(result.structuredContent) return result.structuredContent
    const payload=result.content.find(item=>item.type==='text')
    if(!payload) throw new Error('Calendar MCP did not return JSON')
    return JSON.parse(payload.text)
  }
  return {callTool,close:()=>client.close()}
}
