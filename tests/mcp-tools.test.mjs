import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { mcpServer } from '../src/server/mcp-http.ts'
import { fixture,options,origin } from './mcp-fixture.mjs'
async function connect(t,f,opts){const key=f.access.create(f.owner,opts,origin),server=mcpServer(f.access,f.access.authenticate(key.secret,f.policy));const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);const client=new Client({name:'Synthetic test client',version:'1'});await client.connect(b);t.after(async()=>{await client.close();await server.close()});return{client,key}}
const value=r=>JSON.parse(r.content[0].text)
test('official MCP client discovers tools, reads only scoped credentials and cannot escape read-only grants',async t=>{
    const f=fixture(t),{client}=await connect(t,f,options([f.vault.id]))
    assert.ok((await client.listTools()).tools.some(v=>v.name==='read_password'))
    assert.equal(value(await client.callTool({name:'list_vaults',arguments:{}})).length,1)
    const items=value(await client.callTool({name:'list_items',arguments:{vault_id:f.vault.id}}))
    assert.equal(JSON.stringify(items).includes('fixture-sensitive-password'),false)
    assert.equal(JSON.stringify(items).includes('fixture-user'),false)
    assert.equal(value(await client.callTool({name:'read_password',arguments:{vault_id:f.vault.id,item_id:f.item.id}})).value,'fixture-sensitive-password')
    assert.equal((await client.callTool({name:'read_password',arguments:{vault_id:f.other.id,item_id:f.item.id}})).isError,true)
    assert.equal((await client.callTool({name:'create_password',arguments:{vault_id:f.vault.id,title:'Denied'}})).isError,true)
    assert.equal((await client.callTool({name:'create_vault',arguments:{name:'Denied'}})).isError,true)
})
test('write tools generate passwords, create encrypted items and create vaults only for all-vault grants',async t=>{
    const f=fixture(t),{client}=await connect(t,f,options([],{allVaults:true,canWrite:true}))
    const password=value(await client.callTool({name:'generate_password',arguments:{length:32}})).password
    assert.equal(password.length,32)
    const created=value(await client.callTool({name:'create_password',arguments:{vault_id:f.vault.id,title:'New bot credential',username:'bot-user'}}))
    assert.ok(created.id)
    assert.ok(value(await client.callTool({name:'read_password',arguments:{vault_id:f.vault.id,item_id:created.id}})).value.length>=24)
    const vault=value(await client.callTool({name:'create_vault',arguments:{name:'Bot-owned vault'}}))
    assert.ok(value(await client.callTool({name:'list_vaults',arguments:{}})).some(v=>v.id===vault.id))
    const event=f.store.getAudit(f.owner,vault.id).find(e=>e.action==='vault.created')
    assert.equal(event.source,'mcp');assert.equal(event.actor,f.owner.email)
    assert.equal(JSON.stringify(f.store.adminData(f.owner).audit).includes(password),false)
})
