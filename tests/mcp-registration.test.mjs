import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash, randomBytes} from 'node:crypto'
import {encode} from '@auth/core/jwt'
import {registerClient} from '../src/server/mcp-registration.ts'
import {authorizeStart, oauthConsent, oauthToken, pendingAuthorization, authorizationMetadata, oauthCookie} from '../src/server/mcp-oauth.ts'
import {mcpServer} from '../src/server/mcp-http.ts'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {runtime,context,origin} from './mcp-runtime-fixture.mjs'

const redirect='https://assistant.example.test/callback'
const register=(metadata={})=>registerClient(context(new Request(origin+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Synthetic Grok Bot',redirect_uris:[redirect],token_endpoint_auth_method:'none',...metadata})})))
const verifier=randomBytes(32).toString('base64url'), challenge=createHash('sha256').update(verifier).digest('base64url')
const start=(client,cookies,extra={})=>authorizeStart(context(new Request(origin+'/api/mcp/oauth/authorize?'+new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,resource:origin+'/api/mcp',state:'test-state',...extra})),cookies))
const token=(client,fields={},basic=false)=>oauthToken(context(new Request(origin+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',...(basic?{Authorization:'Basic '+Buffer.from(client.client_id+':'+client.client_secret).toString('base64')}:{})},body:new URLSearchParams({client_id:client.client_id,resource:origin+'/api/mcp',...(!basic&&client.client_secret?{client_secret:client.client_secret}:{}),...fields})})))
async function consent(f,client,{decision='allow',fields={},actor=f.owner}={}) {
 const cookies=new Map();assert.equal((await start(client,cookies)).status,303)
 const id=cookies.get(oauthCookie)
 assert.equal(pendingAuthorization(actor,id).client.id,client.client_id)
 const signed=await encode({secret:f.env.AUTH_SECRET,salt:'authjs.session-token',maxAge:3600,token:{vaultIdentity:{sub:actor.id,email:actor.email,email_verified:true,...(actor.workspaceDomain?{hd:actor.workspaceDomain}:{})},vaultAuthenticatedAt:Date.now()/1000}})
 const response=await oauthConsent(context(new Request(origin+'/api/mcp/oauth/consent',{method:'POST',headers:{Origin:origin,Cookie:'authjs.session-token='+signed,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:id,decision,vaultAccess:'selected',permission:'read',vault:f.vault.id,...fields})}),cookies))
 return response
}

test('dynamic registration grants nothing before consent, validates metadata and bounds unauthenticated registrations',async t=>{
 const f=runtime(t)
 assert.equal((await authorizationMetadata().json()).registration_endpoint,origin+'/register')
 for(const metadata of [{redirect_uris:['http://evil.test/callback']},{redirect_uris:['https://example.test/#fragment']},{redirect_uris:['javascript:alert(1)']},{redirect_uris:[]},{token_endpoint_auth_method:'arbitrary'},{grant_types:['client_credentials']},{scope:'admin'},{client_name:'x'.repeat(81)}])assert.equal((await register(metadata)).status,400)
 const response=await register();assert.equal(response.status,201);const client=await response.json()
 assert.equal(client.client_secret,undefined)
 assert.equal(f.access.list(f.owner).length,0)
 assert.throws(()=>f.access.authenticate(client.client_id,f.policy),e=>e.status===401)
 assert.equal((await start(client,new Map(),{redirect_uri:'https://attacker.test/callback'})).status,400)
 assert.equal((await start(client,new Map(),{code_challenge_method:'plain'})).status,400)
 const denied=await consent(f,client,{decision:'deny'});assert.equal(new URL(denied.headers.get('location')).searchParams.get('error'),'access_denied')
 assert.equal(f.access.list(f.owner).length,0)
 for(let i=0;i<119;i++)assert.equal((await register()).status,201)
 assert.equal((await register()).status,429)
})

test('public OAuth clients bind consent to selected vaults and user, rotate tokens beyond 90 days and stop on revocation',async t=>{
 const f=runtime(t),client=await (await register()).json()
 const foreign=f.store.createVault(f.reader,'Other user vault')
 assert.equal((await consent(f,client,{fields:{vault:foreign.id}})).status,403)
 assert.equal(f.access.list(f.owner).length,0,'failed authorization is atomic')
 const approved=await consent(f,client);assert.equal(approved.status,303)
 const callback=new URL(approved.headers.get('location'));assert.equal(callback.searchParams.get('state'),'test-state')
 const code=callback.searchParams.get('code'), exchange={grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect}
 assert.equal((await token(client,{...exchange,code_verifier:'x'.repeat(43)})).status,400)
 const other=await(await register()).json();assert.equal((await token(other,exchange)).status,400)
 assert.equal((await token(client,{...exchange,redirect_uri:'https://attacker.test/'})).status,400)
 const issued=await(await token(client,exchange)).json();assert.ok(issued.access_token)
 assert.equal((await token(client,exchange)).status,400)
 const principal=f.access.authenticate(issued.access_token,f.policy)
 assert.equal(principal.actor.email,f.owner.email);assert.ok(principal.actor.mcp)
 assert.throws(()=>f.access.authorize(principal,foreign.id),e=>e.status===403)
 assert.throws(()=>f.access.authorize(principal,f.vault.id,true),e=>e.status===403)
 const connection=f.access.list(f.owner)[0];assert.equal(connection.kind,'oauth');assert.equal(connection.expiresAt,null)
 const [transport,serverTransport]=InMemoryTransport.createLinkedPair(),server=mcpServer(f.access,principal),mcp=new Client({name:'synthetic',version:'1'})
 await server.connect(serverTransport);await mcp.connect(transport)
 const read=await mcp.callTool({name:'read_password',arguments:{vault_id:f.vault.id,item_id:f.item.id}});assert.equal(JSON.parse(read.content[0].text).value,'test-only-password-42!')
 await mcp.close();await server.close()
 const original=Date.now;t.after(()=>Date.now=original);Date.now=()=>original()+100*86400000
 const refreshed=await token(client,{grant_type:'refresh_token',refresh_token:issued.refresh_token});assert.equal(refreshed.status,200)
 const next=await refreshed.json()
 assert.throws(()=>f.access.authenticate(issued.access_token,f.policy),e=>e.status===401)
 assert.equal(f.access.authenticate(next.access_token,f.policy).key.id,connection.id)
 f.access.revoke(f.owner,connection.id)
 assert.equal((await token(client,{grant_type:'refresh_token',refresh_token:next.refresh_token})).status,400)
 assert.throws(()=>f.access.authenticate(next.access_token,f.policy),e=>e.status===401)
})

test('confidential dynamic clients require their registered authentication method and support independent user grants',async t=>{
 const f=runtime(t),client=await(await register({token_endpoint_auth_method:'client_secret_basic'})).json()
 assert.equal(client.client_secret_expires_at,0)
 const approved=await consent(f,client,{fields:{vaultAccess:'all',permission:'create'}}),code=new URL(approved.headers.get('location')).searchParams.get('code')
 const exchange={grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect}
 assert.equal((await token(client,exchange)).status,401,'basic client cannot switch to post')
 assert.equal((await token({...client,client_secret:'wrong'},exchange,true)).status,401)
 const issued=await(await token(client,exchange,true)).json();assert.ok(issued.access_token)
 const principal=f.access.authenticate(issued.access_token,f.policy);f.access.authorize(principal,undefined,true,true)
 const second=await consent(f,client,{actor:f.reader,fields:{vaultAccess:'all',permission:'read'}});assert.equal(second.status,303)
 assert.equal(f.access.list(f.reader)[0].kind,'oauth');assert.notEqual(f.access.list(f.reader)[0].id,principal.key.id)
 f.access.revoke(f.reader,f.access.list(f.reader)[0].id)
 assert.equal(f.access.authenticate(issued.access_token,f.policy).actor.id,f.owner.id)
 assert.equal(JSON.stringify(f.store.db.prepare('SELECT * FROM company_mcp_clients').all()).includes(client.client_secret),false)
})

test('reusing a rotated public refresh token revokes the replacement token and its grant',async t=>{
 const f=runtime(t),client=await(await register()).json()
 const approved=await consent(f,client),code=new URL(approved.headers.get('location')).searchParams.get('code')
 const first=await(await token(client,{grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect})).json()
 const next=await(await token(client,{grant_type:'refresh_token',refresh_token:first.refresh_token})).json()
 assert.ok(f.access.authenticate(next.access_token,f.policy))
 assert.equal((await token(client,{grant_type:'refresh_token',refresh_token:first.refresh_token})).status,400)
 assert.throws(()=>f.access.authenticate(next.access_token,f.policy),e=>e.status===401)
 assert.ok(f.access.list(f.owner)[0].revokedAt)
})
