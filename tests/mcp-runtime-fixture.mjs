import {mkdtempSync,rmSync,realpathSync}from'node:fs'
import{join,dirname}from'node:path'
import{tmpdir}from'node:os'
import{randomBytes}from'node:crypto'
import assert from'node:assert/strict'
import{getCompanyStore}from'../src/server/company-store.ts'
import{McpAccess}from'../src/server/mcp-access.ts'
import{parseAccessPolicy}from'../src/server/access-policy.ts'
export const origin='http://127.0.0.1:54321'
export function runtime(t){
 const root=mkdtempSync(join(tmpdir(),'latamware-mcp-runtime-'))
 const env={NODE_ENV:'production',VAULT_AUTH_MODE:'google',VAULT_AUTH_ORIGIN:origin,AUTH_SECRET:randomBytes(48).toString('base64'),GOOGLE_AUTH_CLIENT_ID:'synthetic',GOOGLE_AUTH_CLIENT_SECRET:'synthetic',VAULT_ALLOWED_DOMAINS:'latamware.test',VAULT_ALLOWED_EMAILS:'reader@gmail.com',VAULT_ADMIN_EMAILS:'owner@latamware.test',VAULT_DATABASE_PATH:join(root,'company.sqlite'),VAULT_ENCRYPTION_KEYS:JSON.stringify({v1:randomBytes(32).toString('base64')}),VAULT_ACTIVE_KEY_ID:'v1',VAULT_AUDIT_AUTO:'false'}
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env)
 const store=getCompanyStore()
 t.after(()=>{store.close();for(const[k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;assert.equal(dirname(realpathSync(root)),realpathSync(tmpdir()));rmSync(root,{recursive:true,force:true})})
 const owner=store.authenticate({id:'owner',email:'owner@latamware.test',workspaceDomain:'latamware.test'},Date.now()-2000)
 const reader=store.authenticate({id:'reader',email:'reader@gmail.com'},Date.now()-2000)
 const policy=parseAccessPolicy(env.VAULT_ALLOWED_DOMAINS,env.VAULT_ALLOWED_EMAILS),access=new McpAccess(store)
 const vault=store.createVault(owner,'Synthetic MCP vault'),item=store.saveItem(owner,vault.id,{kind:'password',title:'Synthetic MCP item',password:'test-only-password-42!',username:'test-user',url:'https://example.test',notes:''})
 return{store,owner,reader,policy,access,vault,item,env}
}
export function context(request,cookies=new Map()){
 return{request,url:new URL(request.url),params:{},locals:{},cookies:{get:name=>cookies.has(name)?{value:cookies.get(name)}:undefined,set:(name,value)=>cookies.set(name,value),delete:name=>cookies.delete(name)},redirect:(location,status=302)=>new Response(null,{status,headers:{Location:location}})}
}
