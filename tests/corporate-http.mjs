// Run after `pnpm build`. Exercises the actual standalone server without Google credentials.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { encode } from '@auth/core/jwt'
import { randomBytes,createHash } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

async function freePort() {
    const server = createServer()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = server.address().port
    await new Promise(resolve => server.close(resolve))
    return port
}

async function withServer(configured, check) {
    const dataDirectory = mkdtempSync(join(tmpdir(), 'latamware-company-http-'))
    const port = await freePort()
    const origin = `http://127.0.0.1:${port}`
    const secret = 'synthetic-http-test-secret-0123456789-abcdef-987654321'
    const child = spawn(process.execPath, ['dist/server/entry.mjs'], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
            ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
            VAULT_AUTH_MODE: 'google', VAULT_AUTH_ORIGIN: configured ? origin : '',
            AUTH_SECRET: secret, GOOGLE_AUTH_CLIENT_ID: 'synthetic-client', GOOGLE_AUTH_CLIENT_SECRET: 'synthetic-secret',
            VAULT_ALLOWED_DOMAINS: 'latamware.com,iguapp.tur.ar', VAULT_ALLOWED_EMAILS: 'dapris12@gmail.com,gorguesraul01@gmail.com',
            VAULT_DATABASE_PATH: join(dataDirectory, 'company.sqlite'), VAULT_ENCRYPTION_KEYS: JSON.stringify({ v1: randomBytes(32).toString('base64') }),
            VAULT_ACTIVE_KEY_ID: 'v1', VAULT_ADMIN_EMAILS: 'admin@latamware.com'
        }
    })
    let logs = ''
    child.stdout.on('data', data => { logs = (logs + data).slice(-6000) })
    child.stderr.on('data', data => { logs = (logs + data).slice(-6000) })
    try {
        const deadline = Date.now() + 20000
        let ready = false
        while (Date.now() < deadline && child.exitCode === null) {
            try { await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) }); ready = true; break } catch {}
            await delay(100)
        }
        assert.ok(ready, `Standalone server did not start: ${logs}`)
        await check({ origin, secret })
    } finally {
        const closed = once(child, 'exit')
        if (child.exitCode === null) { child.kill(); await closed }
        assert.equal(dirname(realpathSync(dataDirectory)), realpathSync(tmpdir()))
        assert.ok(dataDirectory.split(/[\\/]/).at(-1).startsWith('latamware-company-http-'))
        rmSync(dataDirectory, { recursive: true, force: true })
    }
}

await withServer(false, async ({ origin }) => {
    for (const path of ['/', '/login', '/api/access', '/api/health', '/api/auth/csrf']) {
        const response = await fetch(origin + path, { redirect: 'manual' })
        assert.equal(response.status, 503, `Missing configuration must block ${path}`)
        assert.match(response.headers.get('x-robots-tag'), /noindex/)
    }
    console.log('PASS: incomplete production configuration blocks application, login, APIs and readiness')
})

await withServer(true, async ({ origin, secret }) => {
    assert.equal((await fetch(origin + '/api/health')).status, 200)
    const root = await fetch(origin, { redirect: 'manual' })
    assert.equal(root.status, 303)
    assert.equal(new URL(root.headers.get('location'), origin).pathname, '/login')
    assert.equal((await fetch(origin + '/api/access')).status, 401)
    const login = await fetch(origin + '/login')
    assert.equal(login.status, 200)
    const loginHtml = await login.text()
    assert.match(login.headers.get('x-robots-tag'), /noindex/)
    assert.ok(loginHtml.includes('name="robots" content="noindex'))
    assert.ok(loginHtml.includes('/manifest.webmanifest'))
    const manifest=await (await fetch(origin+'/manifest.webmanifest')).json()
    assert.equal(manifest.display,'standalone')
    assert.equal(manifest.icons.length,2)
    for(const icon of manifest.icons)assert.equal((await fetch(origin+icon.src)).status,200)
    const robots=await (await fetch(origin+'/robots.txt')).text()
    assert.ok(robots.includes('Disallow: /api/'))
    assert.equal(robots.includes('Sitemap:'),false)
    const sitemap=await fetch(origin+'/sitemap.xml',{redirect:'manual'})
    assert.equal(sitemap.status,410)
    assert.match(sitemap.headers.get('x-robots-tag'),/noindex/)
    const worker=await fetch(origin+'/sw.js')
    assert.equal(worker.status,200)
    assert.match(worker.headers.get('content-type'),/javascript/)
    assert.ok(loginHtml.includes('Continue with Google'))
    assert.ok(!loginHtml.includes(secret) && !loginHtml.includes('synthetic-secret'))
    assert.equal(loginHtml.includes('role="alert"'), false)
    for (const code of ['', 'SessionRequired', 'undefined']) {
        const response = await fetch(origin + '/login?error=' + encodeURIComponent(code))
        assert.equal(response.status, 200)
        assert.equal((await response.text()).includes('role="alert"'), false)
    }
    assert.equal((await fetch(origin + '/favicon.svg')).status, 200)
    const csrf = await fetch(origin + '/api/auth/csrf')
    assert.equal(csrf.status, 200)
    assert.equal(typeof (await csrf.json()).csrfToken, 'string')
    const forged = await fetch(origin + '/api/access', { headers: { cookie: 'authjs.session-token=forged' } })
    assert.equal(forged.status, 401)
    const expiredLogin = await fetch(origin + '/login', { headers: { cookie: 'authjs.session-token=forged' } })
    assert.equal(expiredLogin.status, 200)
    assert.equal((await expiredLogin.text()).includes('role="alert"'), false)

    for (const [email, hd, permitted] of [
        ['employee@latamware.com', 'latamware.com', true],
        ['employee@iguapp.tur.ar', 'iguapp.tur.ar', true],
        ['dapris12@gmail.com', undefined, true],
        ['someone@gmail.com', undefined, false],
        ['employee@latamware.com', undefined, false]
    ]) {
        // Synthetic encrypted application session, not a simulated Google ID token.
        const token = await encode({ secret, salt: 'authjs.session-token', maxAge: 3600, token: {
            vaultIdentity: { sub: 'synthetic-' + email, email, email_verified: true, ...(hd ? { hd } : {}) },
            vaultAuthenticatedAt: Math.floor(Date.now() / 1000)
        } })
        const headers = { cookie: `authjs.session-token=${token}` }
        const response = await fetch(origin + '/api/access', { headers })
        assert.equal(response.status, permitted ? 200 : 401, email)
        if (permitted) {
            assert.deepEqual(await response.json(), { user: { id: 'synthetic-' + email, email, isAdmin: false,...(hd?{workspaceDomain:hd}:{}) } })
            const page = await fetch(origin, { headers, redirect: 'manual' })
            assert.equal(page.status, 200)
            assert.equal(page.headers.get('cache-control'), 'no-store')
            assert.ok((await page.text()).includes(email))
            if (email === 'employee@latamware.com') {
                const legacy = await fetch(origin + '/api/auth/signout', { headers, redirect: 'manual' })
                assert.equal(new URL(legacy.headers.get('location'), origin).pathname, '/logout')
                const confirmation = await fetch(origin + '/logout', { headers })
                assert.equal(confirmation.status, 200)
                assert.ok((await confirmation.text()).includes('Are you sure you want to sign out?'))
                assert.equal((await fetch(origin + '/api/access', { headers })).status, 200, 'GET confirmation must not end the session')
                const noCsrf = await fetch(origin + '/api/auth/signout', {
                    method: 'POST', redirect: 'manual', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: ''
                })
                assert.match(noCsrf.headers.get('location'), /error=MissingCSRF/)
                assert.equal((await fetch(origin + '/api/access', { headers })).status, 200)
                const csrfResponse = await fetch(origin + '/api/auth/csrf', { headers })
                const { csrfToken } = await csrfResponse.json()
                const cookie = headers.cookie + '; ' + csrfResponse.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
                const signout = await fetch(origin + '/api/auth/signout', {
                    method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({ csrfToken, callbackUrl: '/login' })
                })
                assert.equal(signout.status, 302)
                assert.equal(new URL(signout.headers.get('location'), origin).pathname, '/login')
                assert.ok(signout.headers.getSetCookie().some(value => value.startsWith('authjs.session-token=;') && value.includes('Max-Age=0')))
            }
        }
    }
    const makeCookie = async (email, hd) => 'authjs.session-token=' + await encode({ secret, salt: 'authjs.session-token', maxAge: 3600, token: {
        vaultIdentity: { sub: 'synthetic-' + email, email, email_verified: true, ...(hd ? { hd } : {}) }, vaultAuthenticatedAt: Date.now() / 1000
    } })
    const admin = await makeCookie('admin@latamware.com', 'latamware.com')
    const reader = await makeCookie('dapris12@gmail.com')
    let editor = await makeCookie('gorguesraul01@gmail.com')
    const api = async (cookie, path = '', method = 'GET', body = {}, extraHeaders = {}) => {
        const response = await fetch(origin + '/api/company' + path, {
            method, redirect: 'manual', headers: { cookie, ...(method !== 'GET' ? { origin, 'content-type': 'application/json', 'x-vault-request': '1' } : {}), ...extraHeaders },
            ...(method !== 'GET' ? { body: JSON.stringify(body) } : {})
        })
        return { status: response.status, data: await response.json() }
    }
    const adminBoot = await api(admin)
    assert.equal(adminBoot.status, 200)
    assert.equal(adminBoot.data.me.isAdmin, true)
    assert.equal((await api(reader)).data.me.isAdmin, false)
    assert.equal((await api(reader)).data.vaults.length, 0)
    const created = await api(admin, '/vaults', 'POST', { name: 'Shared infrastructure' })
    assert.equal(created.status, 200)
    const id = created.data.id
    const credential = { kind: 'password', title: 'Synthetic hosting', username: 'test-user', password: 'synthetic-credential-123!', url: 'https://example.test', notes: 'synthetic notes' }
    const saved = await api(admin, `/vaults/${id}/items`, 'POST', { content: credential })
    assert.equal(saved.status, 200)
    const mcpConnection=await api(admin,'/me/mcp-connections','POST',{name:'Synthetic HTTP Bot',allVaults:false,canWrite:true,vaultIds:[id],days:7})
    assert.equal(mcpConnection.status,200)
    const mcpHeaders={Authorization:'Bearer '+mcpConnection.data.secret,Accept:'application/json, text/event-stream','Content-Type':'application/json','MCP-Protocol-Version':'2025-11-25'}
    const mcpCall=async(name,args)=>{const response=await fetch(origin+'/api/mcp',{method:'POST',headers:mcpHeaders,body:JSON.stringify({jsonrpc:'2.0',id:42,method:'tools/call',params:{name,arguments:args}})});return{status:response.status,data:await response.json()}}
    const cookieOnlyMcp=await fetch(origin+'/api/mcp',{method:'POST',headers:{cookie:admin,'Content-Type':'application/json'},body:'{}'})
    assert.equal(cookieOnlyMcp.status,401,await cookieOnlyMcp.text())
    assert.equal((await fetch(origin+'/.well-known/oauth-authorization-server')).status,200)
    assert.equal((await fetch(origin+'/.well-known/oauth-protected-resource/api/mcp')).status,200)
    const mcpRead=await mcpCall('read_password',{vault_id:id,item_id:saved.data.id})
    assert.equal(mcpRead.status,200);assert.equal(JSON.parse(mcpRead.data.result.content[0].text).value,credential.password)
    const mcpWrite=await mcpCall('create_password',{vault_id:id,title:'Created by HTTP bot'})
    assert.equal(mcpWrite.status,200);assert.ok(JSON.parse(mcpWrite.data.result.content[0].text).id)
    const mcpItem=JSON.parse(mcpWrite.data.result.content[0].text)
    assert.equal((await api(admin,`/vaults/${id}/items/${mcpItem.id}`,'DELETE',{version:mcpItem.version})).status,200)
    assert.equal((await mcpCall('create_vault',{name:'Denied scope'})).data.result.isError,true)
    assert.ok((await api(admin,`/vaults/${id}/audit/events?source=mcp`)).data.entries.some(entry=>entry.source==='mcp'&&entry.connection==='Synthetic HTTP Bot'))
    assert.equal((await api(admin,`/me/mcp-connections/${mcpConnection.data.connection.id}`,'DELETE')).status,200)
    assert.equal((await mcpCall('list_vaults',{})).status,401)
    console.log('PASS: real MCP routing, bearer authentication, scoped writes, OAuth discovery and bot audit attribution')
    const callback='https://client.example.test/callback'
    const oauthKey=await api(admin,'/me/mcp-connections','POST',{name:'Synthetic OAuth Bot',allVaults:false,canWrite:false,vaultIds:[id],days:7,redirectUri:callback})
    assert.equal(oauthKey.status,200)
    const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url')
    const authQuery=new URLSearchParams({client_id:oauthKey.data.connection.id,redirect_uri:callback,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'fixture-state',resource:origin+'/api/mcp',scope:'vault:access'})
    const authStart=await fetch(origin+'/api/mcp/oauth/authorize?'+authQuery,{headers:{cookie:admin},redirect:'manual'})
    assert.equal(authStart.status,303)
    const authCookies=authStart.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '),consentCookie=admin+'; '+authCookies
    const consentPage=await fetch(origin+'/mcp/authorize',{headers:{cookie:consentCookie}})
    assert.equal(consentPage.headers.get('referrer-policy'),'same-origin','native OAuth form must preserve its same-origin Origin header')
    assert.equal(consentPage.status,200);assert.ok((await consentPage.text()).includes('Synthetic OAuth Bot'))
    const requestId=decodeURIComponent(authCookies.match(/vault_mcp_request=([^;]+)/)[1])
    const approved=await fetch(origin+'/api/mcp/oauth/consent',{method:'POST',headers:{cookie:consentCookie,Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:requestId,decision:'allow'}),redirect:'manual'})
    assert.equal(approved.status,303)
    assert.equal(approved.headers.get('referrer-policy'),'no-referrer','external callback must not receive a referrer')
    const redirect=new URL(approved.headers.get('location'));assert.equal(redirect.origin,new URL(callback).origin);assert.equal(redirect.searchParams.get('state'),'fixture-state')
    const tokenResult=await fetch(origin+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:oauthKey.data.connection.id,client_secret:oauthKey.data.secret,resource:origin+'/api/mcp',grant_type:'authorization_code',code:redirect.searchParams.get('code'),code_verifier:verifier,redirect_uri:callback})})
    assert.equal(tokenResult.status,200);const oauthTokens=await tokenResult.json()
    const oauthRead=await fetch(origin+'/api/mcp',{method:'POST',headers:{...mcpHeaders,Authorization:'Bearer '+oauthTokens.access_token},body:JSON.stringify({jsonrpc:'2.0',id:43,method:'tools/call',params:{name:'read_password',arguments:{vault_id:id,item_id:saved.data.id}}})})
    assert.equal(oauthRead.status,200);assert.equal(JSON.parse((await oauthRead.json()).result.content[0].text).value,credential.password)
    await api(admin,`/me/mcp-connections/${oauthKey.data.connection.id}`,'DELETE')
    console.log('PASS: real OAuth authorization page, owner consent, PKCE exchange and bearer MCP read')
    const discovery=await(await fetch(origin+'/.well-known/oauth-authorization-server')).json()
    assert.equal(discovery.registration_endpoint,origin+'/register')
    const registration=await fetch(discovery.registration_endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Dynamic HTTP Bot',redirect_uris:[callback],token_endpoint_auth_method:'none'})})
    assert.equal(registration.status,201);const dynamicClient=await registration.json()
    const dynamicStart=await fetch(origin+'/api/mcp/oauth/authorize?'+new URLSearchParams({...Object.fromEntries(authQuery),client_id:dynamicClient.client_id}),{redirect:'manual'})
    assert.equal(dynamicStart.status,303)
    const dynamicCookie=dynamicStart.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '),dynamicSession=admin+'; '+dynamicCookie
    const dynamicPage=await fetch(origin+'/mcp/authorize',{headers:{cookie:dynamicSession}})
    assert.equal(dynamicPage.headers.get('referrer-policy'),'same-origin')
    assert.equal(dynamicPage.status,200);const consentHtml=await dynamicPage.text();assert.ok(consentHtml.includes('Dynamic HTTP Bot'));assert.ok(consentHtml.includes('name="vaultAccess"'))
    const dynamicForm=new URLSearchParams({request:decodeURIComponent(dynamicCookie.match(/vault_mcp_request=([^;]+)/)[1]),decision:'allow',vaultAccess:'selected',permission:'read',vault:id})
    for(const untrustedOrigin of [undefined,'null','https://attacker.example.test']) {
        const rejected=await fetch(origin+'/api/mcp/oauth/consent',{method:'POST',headers:{cookie:dynamicSession,...(untrustedOrigin?{Origin:untrustedOrigin}:{}),'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded'},body:dynamicForm,redirect:'manual'})
        assert.equal(rejected.status,403,'missing, opaque and foreign origins remain blocked')
    }
    const dynamicApproved=await fetch(origin+'/api/mcp/oauth/consent',{method:'POST',headers:{cookie:dynamicSession,Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded'},body:dynamicForm,redirect:'manual'})
    assert.equal(dynamicApproved.status,303)
    const dynamicExchange=await fetch(origin+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:dynamicClient.client_id,resource:origin+'/api/mcp',grant_type:'authorization_code',code:new URL(dynamicApproved.headers.get('location')).searchParams.get('code'),code_verifier:verifier,redirect_uri:callback})})
    assert.equal(dynamicExchange.status,200);const dynamicTokens=await dynamicExchange.json()
    const dynamicRead=await fetch(origin+'/api/mcp',{method:'POST',headers:{...mcpHeaders,Authorization:'Bearer '+dynamicTokens.access_token},body:JSON.stringify({jsonrpc:'2.0',id:44,method:'tools/call',params:{name:'read_password',arguments:{vault_id:id,item_id:saved.data.id}}})})
    assert.equal(dynamicRead.status,200);assert.equal(JSON.parse((await dynamicRead.json()).result.content[0].text).value,credential.password)
    const dynamicGrant=(await api(admin,'/me/mcp-connections')).data.find(c=>c.kind==='oauth')
    assert.equal(dynamicGrant.name,'Dynamic HTTP Bot');assert.equal(dynamicGrant.expiresAt,null)
    await api(admin,`/me/mcp-connections/${dynamicGrant.id}`,'DELETE')
    const dynamicRefresh=await fetch(origin+'/api/mcp/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:dynamicClient.client_id,resource:origin+'/api/mcp',grant_type:'refresh_token',refresh_token:dynamicTokens.refresh_token})})
    assert.equal(dynamicRefresh.status,400)
    console.log('PASS: dynamic OAuth registration, user-selected grants, real MCP read and revocation')
    assert.equal((await api(reader, `/vaults/${id}`)).status, 404)
    assert.equal((await api(admin, `/vaults/${id}/members`, 'POST', { email: 'dapris12@gmail.com', role: 'reader' })).status, 200)
    assert.equal((await api(reader, `/vaults/${id}/audit/events`)).status,403)
    assert.equal((await api(reader, `/vaults/${id}/audit/seals`)).status,403)
    assert.equal((await api(reader, '/admin/audit/events')).status,403)
    assert.equal((await api(reader, '/admin/audit/seals')).status,403)
    const history=await api(admin, `/vaults/${id}/audit/events`)
    assert.equal(history.status,200)
    assert.ok(history.data.total>0)
    assert.equal((await api(admin, `/vaults/${id}/audit/seals`)).data.integrity,'intact')
    assert.equal((await api(reader, `/vaults/${id}`)).data.items[0].password, credential.password)
    const initialHtml = await (await fetch(origin + '/', { headers: { cookie: reader } })).text()
    assert.ok(initialHtml.includes('Shared infrastructure'), 'shared vault index must be in the initial HTML')
    assert.equal(initialHtml.includes(credential.password), false, 'bootstrap must not serialize credentials')
    const itemPath = `/vaults/${id}/items/${saved.data.id}`
    assert.equal((await api(reader, itemPath + '/pin', 'POST', { pinned: true })).status, 200)
    assert.equal((await api(reader, `/vaults/${id}`)).data.items[0].pinned, true)
    assert.equal((await api(admin, `/vaults/${id}`)).data.items[0].pinned, false)
    assert.equal((await api(reader, itemPath + '/copy', 'POST', { field: 'username' })).data.value, credential.username)
    assert.equal((await api(reader, itemPath + '/copy', 'POST', { field: 'password' })).data.value, credential.password)
    assert.equal((await api(reader, itemPath + '/copy', 'POST', { field: 'password' }, { origin: 'https://attacker.test' })).status, 403)
    const activity = (await api(admin, `/vaults/${id}/audit`)).data
    assert.ok(activity.some(entry => entry.action === 'item.password_copy_requested' && entry.actor === 'dapris12@gmail.com' && entry.target === credential.title))
    assert.equal(JSON.stringify(activity).includes(credential.password), false)
    const backup = await api(reader, '/export', 'POST', { vaultIds: [id] })
    assert.equal(backup.status, 200)
    assert.equal(backup.data.vaults[0].items[0].password, credential.password)
    assert.equal((await api(reader, '/export', 'POST', { vaultIds: [adminBoot.data.vaults[0].id] })).status, 404)
    assert.equal((await api(reader, `/vaults/${id}/items`, 'POST', { content: credential })).status, 403)
    assert.equal((await api(reader, '/admin')).status, 403)
    assert.equal((await api(admin, `/vaults/${id}/members`, 'POST', { email: 'gorguesraul01@gmail.com', role: 'editor' })).status, 200)
    assert.equal((await api(admin, `/vaults/${id}/members`)).data.find(member => member.email === 'gorguesraul01@gmail.com').pending, true)
    assert.equal((await api(editor, `/vaults/${id}`)).data.role, 'editor')
    assert.equal((await api(editor, `/vaults/${id}/items/${saved.data.id}`, 'PATCH', { content: { ...credential, password: 'updated-synthetic-password' }, version: 1 })).status, 200)
    assert.equal((await api(admin, `/vaults/${id}/items/${saved.data.id}`, 'PATCH', { content: credential, version: 1 })).status, 409)
    assert.equal((await api(reader, `/vaults/${id}`)).data.items[0].password, 'updated-synthetic-password')
    assert.equal((await api(admin, '/vaults', 'POST', { name: 'Forged origin' }, { origin: 'https://attacker.test' })).status, 403)
    assert.equal((await api(admin, '/vaults', 'POST', { name: 'Missing origin' }, { origin: '' })).status, 403)
    assert.equal((await api(admin, '/vaults', 'POST', { name: 'Missing CSRF header' }, { 'x-vault-request': '' })).status, 403)
    const membership = (await api(admin, `/vaults/${id}/members`)).data.find(member => member.email === 'dapris12@gmail.com')
    assert.equal((await api(admin, `/vaults/${id}/members/${membership.id}`, 'DELETE')).status, 200)
    assert.equal((await api(reader, `/vaults/${id}`)).status, 404)
    assert.equal((await api(reader, itemPath + '/pin', 'POST', { pinned: false })).status, 404)
    assert.equal((await api(reader, itemPath + '/copy', 'POST', { field: 'password' })).status, 404)
    assert.equal((await api(reader, '/export', 'POST', { vaultIds: [id] })).status, 404)
    const privateVault = (await api(editor, '/vaults', 'POST', { name: 'Private to editor' })).data.id
    assert.equal((await api(admin, `/vaults/${privateVault}`)).status, 404)
    assert.equal((await api(reader, `/admin/vaults/${privateVault}/recover`, 'POST')).status, 403)
    assert.equal((await api(admin, `/admin/vaults/${privateVault}/recover`, 'POST')).status, 200)
    assert.equal((await api(admin, `/vaults/${privateVault}`)).data.role, 'admin')
    assert.ok((await api(admin, `/vaults/${privateVault}/audit`)).data.some(entry => entry.action === 'vault.recovered'))
    assert.equal((await api(admin, '/admin/users/synthetic-gorguesraul01%40gmail.com/status', 'POST', { disabled: true })).status, 200)
    assert.equal((await api(editor)).status, 401)
    const disabledLogin = await fetch(origin + '/login', { headers: { cookie: editor }, redirect: 'manual' })
    assert.equal(disabledLogin.status, 200, 'disabled sessions must not cause a login redirect loop')
    assert.equal((await api(admin, '/admin/users/synthetic-gorguesraul01%40gmail.com/status', 'POST', { disabled: false })).status, 200)
    assert.equal((await api(editor)).status, 401, 'reenabling does not restore old sessions')
    await delay(5)
    editor = await makeCookie('gorguesraul01@gmail.com')
    assert.equal((await api(editor)).status, 200)
    // Synthetic tokens are minted in the parent process. Allow Windows clock
    // granularity between processes before comparing against server revocation.
    await delay(30)
    assert.equal((await api(editor, '/me/revoke-sessions', 'POST')).status, 200)
    assert.equal((await api(editor)).status, 401)
    console.log('PASS: corporate Google identities, shared encrypted data, all permission checks, CSRF, edit conflicts, recovery and session revocation')
})
