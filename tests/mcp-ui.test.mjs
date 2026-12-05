import assert from'node:assert/strict'
import test from'node:test'
import{setupBrowser}from'./browser.mjs'
setupBrowser();globalThis.IS_REACT_ACT_ENVIRONMENT=true
const React=await import('react'),{createRoot}=await import('react-dom/client')
const{default:McpConnections}=await import('../src/components/company/mcp-connections.tsx')
const{default:ActivityFeed}=await import('../src/components/company/activity-feed.tsx')
const{setLanguage}=await import('../src/logic/i18n.ts')
async function mount(component,fetcher,check){const original=globalThis.fetch;globalThis.fetch=fetcher;const host=document.createElement('div');document.body.append(host);const root=createRoot(host);try{await setLanguage('es',false);await React.act(async()=>root.render(component));await check(host)}finally{await React.act(async()=>root.unmount());host.remove();globalThis.fetch=original;await setLanguage('en',false)}}
test('connection UI defaults to least privilege, shows its secret only once and confirms revocation',async()=>{
 const requests=[],secret='lv_mcp_'+'t'.repeat(43),connection={id:'connection',name:'Grok Bot',prefix:secret.slice(0,15),allVaults:true,canWrite:true,vaultIds:[],createdAt:Date.now(),expiresAt:Date.now()+86400000,lastUsedAt:null,revokedAt:null,redirectUri:null}
 await mount(React.createElement(McpConnections,{vaults:[{id:'vault',name:'Shared vault',role:'reader',version:1,updatedAt:0,itemCount:0}]}),async(path,opts)=>{requests.push({path,...opts});return Response.json(opts.method==='GET'?[]:opts.method==='POST'?{connection,secret}:{ok:true})},async host=>{
  assert.equal(host.querySelector('input[type=checkbox]').checked,false)
  const input=host.querySelector('input[placeholder]')
  await React.act(async()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,'Grok Bot');input.dispatchEvent(new window.Event('input',{bubbles:true}))})
  await React.act(async()=>host.querySelectorAll('input[type=checkbox]')[0].click())
  await React.act(async()=>[...host.querySelectorAll('label')].find(e=>e.textContent.includes('Permitir generar')).querySelector('input').click())
  await React.act(async()=>host.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})))
  const body=JSON.parse(requests.find(r=>r.method==='POST').body)
  assert.equal(body.allVaults,true);assert.equal(body.canWrite,true);assert.deepEqual(body.vaultIds,[])
  assert.equal(host.querySelector('input[type=password]').value,secret)
  assert.equal(JSON.stringify(window.localStorage).includes(secret),false)
  await React.act(async()=>[...host.querySelectorAll('button')].find(e=>e.textContent==='Ya guardé la key').click())
  assert.equal([...host.querySelectorAll('input')].some(e=>e.value===secret),false)
  await React.act(async()=>[...host.querySelectorAll('button')].find(e=>e.textContent==='Revocar conexión').click())
  assert.equal(requests.filter(r=>r.method==='DELETE').length,0)
  await React.act(async()=>[...host.querySelectorAll('button')].find(e=>e.textContent==='Confirmar revocación').click())
  assert.equal(requests.filter(r=>r.method==='DELETE').length,1)
  assert.ok(host.textContent.includes('Revocada'))
 })
})
test('activity displays bot ownership and connection attribution, and can filter MCP separately from web actions',async()=>{
 const queries=[]
 await mount(React.createElement(ActivityFeed),async path=>{const url=new URL(path,'https://vault.test');queries.push(url);return Response.json({entries:[{id:1,action:'item.password_read',actor:'owner@latamware.test',target:'Hosting',createdAt:Date.now(),source:'mcp',connection:'Grok Bot',keyId:'public-key-id'}],total:1,page:1,pages:1,asOf:1})},async host=>{
  assert.ok(host.textContent.includes('Bot · MCP'));assert.ok(host.textContent.includes('Grok Bot'));assert.ok(host.textContent.includes('owner@latamware.test'))
  const summary=host.querySelector('summary[aria-label="Filtrar por origen"]')
  await React.act(async()=>summary.click())
  await React.act(async()=>[...summary.parentElement.querySelectorAll('[role=option]')].find(e=>e.textContent==='Bot · MCP').click())
  assert.equal(queries.at(-1).searchParams.get('source'),'mcp')
 })
})
