import assert from'node:assert/strict'
import test from'node:test'
import{Client}from'@modelcontextprotocol/sdk/client/index.js'
import{StreamableHTTPClientTransport}from'@modelcontextprotocol/sdk/client/streamableHttp.js'
import{mcpHandler}from'../src/server/mcp-http.ts'
import{runtime,context,origin}from'./mcp-runtime-fixture.mjs'
import{options}from'./mcp-fixture.mjs'
test('Streamable HTTP authenticates every request, denies browser-cookie-only access and enforces write grants',async t=>{
 const f=runtime(t),key=f.access.create(f.owner,options([],{allVaults:true,canWrite:true}),origin)
 const http=async(input,init)=>mcpHandler(context(input instanceof Request?input:new Request(input,init)))
 assert.equal((await http(origin+'/api/mcp',{method:'POST',headers:{cookie:'authjs.session-token=fake'}})).status,401)
 const badOrigin=await http(origin+'/api/mcp',{method:'POST',headers:{Authorization:'Bearer '+key.secret,Origin:'https://attacker.test'}})
 assert.equal(badOrigin.status,403)
 assert.equal((await http(origin+'/api/mcp?key='+key.secret,{headers:{Authorization:'Bearer '+key.secret}})).status,400)
 const client=new Client({name:'Untrusted claimed client',version:'1'})
 const transport=new StreamableHTTPClientTransport(new URL(origin+'/api/mcp'),{fetch:http,requestInit:{headers:{Authorization:'Bearer '+key.secret}}})
 t.after(()=>client.close())
 await client.connect(transport)
 const tools=await client.listTools();assert.ok(tools.tools.some(v=>v.name==='create_password'))
 const result=await client.callTool({name:'read_password',arguments:{vault_id:f.vault.id,item_id:f.item.id}})
 assert.equal(JSON.parse(result.content[0].text).value,'test-only-password-42!')
 const created=await client.callTool({name:'create_password',arguments:{vault_id:f.vault.id,title:'Saved via HTTP'}})
 assert.ok(JSON.parse(created.content[0].text).id)
 assert.ok(f.store.getAudit(f.owner,f.vault.id).some(v=>v.source==='mcp'&&v.connection===key.connection.name))
 const log=JSON.stringify(f.store.adminData(f.owner).audit)
 assert.equal(log.includes(key.secret),false);assert.equal(log.includes('test-only-password-42!'),false)
 assert.equal(log.includes('Untrusted claimed client'),false)
 f.access.revoke(f.owner,key.connection.id)
 await assert.rejects(client.callTool({name:'list_vaults',arguments:{}}))
})
