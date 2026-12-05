import { mkdtempSync,rmSync,realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { CompanyStore } from '../src/server/company-store.ts'
import { McpAccess } from '../src/server/mcp-access.ts'
import { parseAccessPolicy } from '../src/server/access-policy.ts'
export const origin='http://127.0.0.1:54321'
export function fixture(t){
    const root=mkdtempSync(join(tmpdir(),'latamware-mcp-test-'))
    const settings={path:join(root,'company.sqlite'),keys:{v1:randomBytes(32)},activeKey:'v1',admins:['owner@latamware.test']}
    const store=new CompanyStore(settings)
    t.after(()=>{store.close();assert.equal(dirname(realpathSync(root)),realpathSync(tmpdir()));rmSync(root,{recursive:true,force:true})})
    const owner=store.authenticate({id:'owner',email:'owner@latamware.test',workspaceDomain:'latamware.test'},Date.now()-1000)
    const reader=store.authenticate({id:'reader',email:'reader@gmail.com'},Date.now()-1000)
    const policy=parseAccessPolicy('latamware.test','reader@gmail.com'),vault=store.createVault(owner,'Allowed'),other=store.createVault(owner,'Excluded')
    store.share(owner,vault.id,reader.email,'reader',policy)
    const item=store.saveItem(owner,vault.id,{kind:'password',title:'Synthetic hosting',username:'fixture-user',password:'fixture-sensitive-password',url:'https://example.test',notes:''})
    return{root,settings,store,owner,reader,policy,vault,other,item,access:new McpAccess(store)}
}
export const options=(vaultIds=[],extra={})=>({name:'Synthetic Grok Bot',allVaults:false,canWrite:false,vaultIds,days:30,...extra})
