import assert from'node:assert/strict'
import test from'node:test'
import{createHash,randomBytes}from'node:crypto'
import{encode}from'@auth/core/jwt'
import{authorizeStart,oauthConsent,oauthToken,pendingAuthorization,resourceMetadata,authorizationMetadata,oauthCookie}from'../src/server/mcp-oauth.ts'
import{runtime,context,origin}from'./mcp-runtime-fixture.mjs'
import{options}from'./mcp-fixture.mjs'
test('OAuth uses exact redirects, explicit owner consent, resource binding, single-use S256 codes and rotating refresh tokens',async t=>{
 const f=runtime(t),redirect='https://client.example.test/oauth/callback',key=f.access.create(f.owner,options([f.vault.id],{redirectUri:redirect}),origin)
 assert.equal((await resourceMetadata().json()).resource,origin+'/api/mcp')
 assert.deepEqual((await authorizationMetadata().json()).code_challenge_methods_supported,['S256'])
 const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url')
 const params=new URLSearchParams({client_id:key.connection.id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'opaque-client-state',resource:origin+'/api/mcp',scope:'vault:access'})
 const cookies=new Map()
 assert.equal((await authorizeStart(context(new Request(origin+'/api/mcp/oauth/authorize?'+new URLSearchParams({...Object.fromEntries(params),redirect_uri:'https://attacker.test/'})),cookies))).status,400)
 assert.equal((await authorizeStart(context(new Request(origin+'/api/mcp/oauth/authorize?'+params),cookies))).status,303)
 const requestId=cookies.get(oauthCookie)
 assert.throws(()=>pendingAuthorization(f.reader,requestId),e=>e.status===403)
 const signed=await encode({secret:f.env.AUTH_SECRET,salt:'authjs.session-token',maxAge:3600,token:{vaultIdentity:{sub:f.owner.id,email:f.owner.email,email_verified:true,hd:'latamware.test'},vaultAuthenticatedAt:Date.now()/1000}})
 const consentRequest=originHeader=>new Request(origin+'/api/mcp/oauth/consent',{method:'POST',headers:{Origin:originHeader,Cookie:'authjs.session-token='+signed,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:requestId,decision:'allow'})})
 assert.equal((await oauthConsent(context(consentRequest('https://attacker.test'),cookies))).status,403)
 const consent=await oauthConsent(context(consentRequest(origin),cookies));assert.equal(consent.status,303)
 const callback=new URL(consent.headers.get('location'));assert.equal(callback.origin,new URL(redirect).origin);assert.equal(callback.searchParams.get('state'),'opaque-client-state')
 const code=callback.searchParams.get('code')
 const tokenRequest=extra=>context(new Request(origin+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:key.connection.id,client_secret:key.secret,resource:origin+'/api/mcp',...extra})}))
 assert.equal((await oauthToken(tokenRequest({grant_type:'authorization_code',code,code_verifier:'bad',redirect_uri:redirect}))).status,400)
 const exchange={grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect}
 const response=await oauthToken(tokenRequest(exchange));assert.equal(response.status,200);const issued=await response.json()
 assert.equal((await oauthToken(tokenRequest(exchange))).status,400)
 assert.equal(f.access.authenticate(issued.access_token,f.policy).key.id,key.connection.id)
 const rotated=await oauthToken(tokenRequest({grant_type:'refresh_token',refresh_token:issued.refresh_token}));assert.equal(rotated.status,200);const next=await rotated.json()
 assert.equal((await oauthToken(tokenRequest({grant_type:'refresh_token',refresh_token:issued.refresh_token}))).status,400)
 assert.throws(()=>f.access.authenticate(issued.access_token,f.policy),e=>e.status===401)
 assert.equal(f.access.authenticate(next.access_token,f.policy).key.id,key.connection.id)
 assert.equal((await oauthToken(tokenRequest({grant_type:'refresh_token',refresh_token:next.refresh_token,resource:'https://attacker.test/api/mcp'}))).status,400)
 const stored=JSON.stringify(f.store.db.prepare('SELECT * FROM company_mcp_oauth_tokens').all())
 assert.equal(stored.includes(next.access_token),false);assert.equal(stored.includes(next.refresh_token),false)
 f.access.revoke(f.owner,key.connection.id)
 assert.throws(()=>f.access.authenticate(next.access_token,f.policy),e=>e.status===401)
})
