import type { APIContext } from "astro"
import { readAuthSettings } from "./auth"
import { readCompanySession } from "./company-session"
import { CompanyError, getCompanyStore } from "./company-store"
import { McpAccess, newToken, tokenHash, type McpPrincipal } from "./mcp-access"
import { registeredClient, type RegisteredClient } from "./mcp-registration"
import { boundedBody, mcpHeaders, MCP_SCOPE } from "./mcp-http"
import type { CompanyUser } from "../interfaces/company"

export const oauthCookie = "vault_mcp_request"
type Pending = {
    id: string
    key_id?: string
    client_id?: string
    redirect_uri: string
    challenge: string
    state: string
    expires_at: number
}
const config = () => {
    const settings = readAuthSettings()
    if (settings.mode !== "google") throw new CompanyError(503, "MCP requires Google company mode.")
    return settings
}
const fail = (error: unknown, code = "invalid_request") =>
    Response.json(
        {
            error: code,
            error_description: error instanceof CompanyError ? error.message : "OAuth request failed."
        },
        { status: error instanceof CompanyError ? error.status : 400, headers: mcpHeaders }
    )
export function resourceMetadata() {
    try {
        const { origin } = config()
        return Response.json(
            {
                resource: origin + "/api/mcp",
                resource_name: "LATAMWare Vault",
                authorization_servers: [origin],
                scopes_supported: [MCP_SCOPE],
                bearer_methods_supported: ["header"]
            },
            { headers: mcpHeaders }
        )
    } catch (error) {
        return fail(error)
    }
}
export function authorizationMetadata() {
    try {
        const { origin } = config()
        return Response.json(
            {
                issuer: origin,
                authorization_endpoint: origin + "/api/mcp/oauth/authorize",
                token_endpoint: origin + "/api/mcp/oauth/token",
                registration_endpoint: origin + "/register",
                response_types_supported: ["code"],
                grant_types_supported: ["authorization_code", "refresh_token"],
                code_challenge_methods_supported: ["S256"],
                token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
                scopes_supported: [MCP_SCOPE]
            },
            { headers: mcpHeaders }
        )
    } catch (error) {
        return fail(error)
    }
}
export async function authorizeStart(context: APIContext) {
    try {
        const settings = config(),
            params = context.url.searchParams,
            access = new McpAccess(getCompanyStore())
        const client = params.get("client_id") ?? "",
            redirect = params.get("redirect_uri") ?? "",
            challenge = params.get("code_challenge") ?? "",
            state = params.get("state") ?? ""
        if (
            params.get("response_type") !== "code" ||
            params.get("code_challenge_method") !== "S256" ||
            !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
            state.length > 1024 ||
            params.get("resource") !== settings.origin + "/api/mcp" ||
            (params.get("scope") && params.get("scope") !== MCP_SCOPE)
        )
            throw new CompanyError(400, "Invalid OAuth authorization request.")
        const dynamic = registeredClient(access.store, client)
        const principal = dynamic ? null : access.principal(client, settings.policy)
        if (
            dynamic
                ? !JSON.parse(dynamic.redirect_uris).includes(redirect)
                : !principal?.key.redirect_uri || principal.key.redirect_uri !== redirect
        )
            throw new CompanyError(400, "OAuth callback does not match this connection.")
        const db = access.store.db
        db.prepare("DELETE FROM company_mcp_oauth_requests WHERE expires_at<=?").run(Date.now())
        db.prepare("DELETE FROM company_mcp_oauth_codes WHERE expires_at<=?").run(Date.now())
        db.prepare("DELETE FROM company_mcp_client_requests WHERE expires_at<=?").run(Date.now())
        db.prepare(
            "DELETE FROM company_mcp_oauth_tokens WHERE key_id IN (SELECT id FROM company_mcp_keys WHERE revoked_at IS NOT NULL OR expires_at<=?)"
        ).run(Date.now())
        const count = db
            .prepare(
                dynamic
                    ? "SELECT count(*) n FROM company_mcp_client_requests WHERE client_id=?"
                    : "SELECT count(*) n FROM company_mcp_oauth_requests WHERE key_id=?"
            )
            .get(client) as {
            n: number
        }
        if (count.n >= 20) throw new CompanyError(429, "Too many authorization attempts. Retry later.")
        if (
            dynamic &&
            (db.prepare("SELECT count(*) n FROM company_mcp_client_requests").get() as { n: number }).n >= 1000
        )
            throw new CompanyError(429, "Too many authorization attempts. Retry later.")
        const id = newToken("lv_request_")
        db.prepare(
            dynamic
                ? "INSERT INTO company_mcp_client_requests VALUES(?,?,?,?,?,?)"
                : "INSERT INTO company_mcp_oauth_requests VALUES(?,?,?,?,?,?)"
        ).run(id, client, redirect, challenge, state, Date.now() + 600000)
        context.cookies.set(oauthCookie, id, {
            httpOnly: true,
            secure: settings.origin.startsWith("https:"),
            sameSite: "lax",
            path: "/",
            maxAge: 600
        })
        return context.redirect("/mcp/authorize", 303)
    } catch (error) {
        return fail(error)
    }
}
export function pendingAuthorization(
    actor: CompanyUser,
    id: string
): { pending: Pending; access: McpAccess; principal?: McpPrincipal; client?: RegisteredClient } {
    const settings = config(),
        access = new McpAccess(getCompanyStore())
    const pending = access.store.db
        .prepare("SELECT * FROM company_mcp_oauth_requests WHERE id=? AND expires_at>?")
        .get(id, Date.now()) as Pending | undefined
    if (!pending) {
        const dynamic = access.store.db
            .prepare("SELECT * FROM company_mcp_client_requests WHERE id=? AND expires_at>?")
            .get(id, Date.now()) as Pending | undefined
        const client = dynamic?.client_id ? registeredClient(access.store, dynamic.client_id) : undefined
        if (!dynamic || !client)
            throw new CompanyError(400, "This authorization request expired. Start the connection again.")
        return { pending: dynamic, client, access }
    }
    const principal = access.principal(pending.key_id!, settings.policy)
    if (principal.actor.id !== actor.id) throw new CompanyError(403, "Sign in with the owner of this MCP connection.")
    return { pending, principal, access }
}
export async function oauthConsent(context: APIContext) {
    try {
        const settings = config()
        if (context.request.headers.get("origin") !== settings.origin)
            throw new CompanyError(403, "Invalid request origin.")
        const session = await readCompanySession(context.request, settings)
        if (!session.user) throw new CompanyError(401, "Please sign in again.")
        const body = new URLSearchParams(await boundedBody(context.request, 4096)),
            id = context.cookies.get(oauthCookie)?.value ?? ""
        if (!id || body.get("request") !== id) throw new CompanyError(403, "Invalid OAuth authorization request.")
        const { pending, principal, client, access } = pendingAuthorization(session.user, id)
        const redirect = new URL(pending.redirect_uri),
            allow = body.get("decision") === "allow"
        access.store.db.exec("BEGIN IMMEDIATE")
        try {
            const removed = access.store.db
                .prepare(
                    client
                        ? "DELETE FROM company_mcp_client_requests WHERE id=?"
                        : "DELETE FROM company_mcp_oauth_requests WHERE id=?"
                )
                .run(id)
            if (!removed.changes)
                throw new CompanyError(400, "This authorization request expired. Start the connection again.")
            if (allow) {
                if (
                    client &&
                    (!["selected", "all"].includes(body.get("vaultAccess") ?? "") ||
                        !["read", "create"].includes(body.get("permission") ?? ""))
                )
                    throw new CompanyError(400, "Check the MCP connection settings.")
                const grantId = client
                    ? access.create(
                          session.user,
                          {
                              name: client.name,
                              allVaults: body.get("vaultAccess") === "all",
                              canWrite: body.get("permission") === "create",
                              vaultIds: body.get("vaultAccess") === "all" ? [] : body.getAll("vault"),
                              days: 30,
                              redirectUri: pending.redirect_uri
                          },
                          settings.origin,
                          client.id
                      ).connection.id
                    : principal!.key.id
                const code = newToken("lv_code_")
                access.store.db
                    .prepare(
                        "INSERT INTO company_mcp_oauth_codes(code_hash,key_id,redirect_uri,challenge,expires_at,client_id) VALUES(?,?,?,?,?,?)"
                    )
                    .run(
                        tokenHash(code),
                        grantId,
                        pending.redirect_uri,
                        pending.challenge,
                        Date.now() + 60000,
                        client?.id ?? null
                    )
                redirect.searchParams.set("code", code)
            } else redirect.searchParams.set("error", "access_denied")
            if (pending.state) redirect.searchParams.set("state", pending.state)
            access.store.auditAccess(
                session.user,
                allow ? "mcp.oauth_approved" : "mcp.oauth_denied",
                client?.name ?? principal!.key.name
            )
            access.store.db.exec("COMMIT")
        } catch (error) {
            access.store.db.exec("ROLLBACK")
            throw error
        }
        context.cookies.delete(oauthCookie, { path: "/" })
        return new Response(null, {
            status: 303,
            headers: { ...mcpHeaders, "Referrer-Policy": "no-referrer", Location: redirect.href }
        })
    } catch (error) {
        return fail(error)
    }
}
export async function oauthToken(context: APIContext) {
    let clientValidated = false
    try {
        const settings = config(),
            request = context.request
        if (request.headers.has("origin") && request.headers.get("origin") !== settings.origin)
            throw new CompanyError(403, "Invalid request origin.")
        if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
            throw new CompanyError(415, "Send a form-encoded token request.")
        const body = new URLSearchParams(await boundedBody(request, 8192))
        if (body.get("resource") !== settings.origin + "/api/mcp")
            throw new CompanyError(400, "Invalid OAuth resource.")
        let client = body.get("client_id") ?? "",
            secret = body.get("client_secret") ?? ""
        const basic = request.headers.get("authorization")
        if (basic) {
            if (!basic.startsWith("Basic ") || secret || basic.length > 1024)
                throw new CompanyError(401, "Invalid OAuth client.")
            const decoded = Buffer.from(basic.slice(6), "base64").toString(),
                split = decoded.indexOf(":")
            if (split < 0) throw new CompanyError(401, "Invalid OAuth client.")
            const basicClient = decodeURIComponent(decoded.slice(0, split))
            if (client && client !== basicClient) throw new CompanyError(401, "Invalid OAuth client.")
            client = basicClient
            secret = decodeURIComponent(decoded.slice(split + 1))
        }
        const access = new McpAccess(getCompanyStore()),
            dynamic = registeredClient(access.store, client)
        let principal: McpPrincipal | undefined
        if (dynamic) {
            if (
                dynamic.auth_method === "none"
                    ? Boolean(secret || basic)
                    : !secret ||
                      tokenHash(secret) !== dynamic.secret_hash ||
                      (dynamic.auth_method === "client_secret_basic" ? !basic : Boolean(basic))
            )
                throw new CompanyError(401, "Invalid OAuth client.")
        } else {
            if (!secret.startsWith("lv_mcp_")) throw new CompanyError(401, "Invalid OAuth client.")
            principal = access.authenticate(secret, settings.policy)
            if (principal.key.id !== client || !principal.key.redirect_uri)
                throw new CompanyError(401, "Invalid OAuth client.")
        }
        clientValidated = true
        // A replay means the old refresh token may have been stolen. Revoke
        // this user's grant, including its replacement token, outside rollback.
        if (dynamic && body.get("grant_type") === "refresh_token") {
            const reused = access.store.db
                .prepare("SELECT key_id FROM company_mcp_used_refresh WHERE token_hash=? AND client_id=?")
                .get(tokenHash(body.get("refresh_token") ?? ""), client) as { key_id: string } | undefined
            if (reused) {
                const compromised = access.principal(reused.key_id, settings.policy)
                access.revoke(compromised.actor, compromised.key.id)
                throw new CompanyError(400, "Invalid or expired refresh token.")
            }
        }
        const db = access.store.db
        db.exec("BEGIN IMMEDIATE")
        try {
            if (body.get("grant_type") === "authorization_code") {
                const code = body.get("code") ?? "",
                    verifier = body.get("code_verifier") ?? ""
                const saved = db
                    .prepare(
                        dynamic
                            ? "SELECT * FROM company_mcp_oauth_codes WHERE code_hash=? AND client_id=? AND expires_at>?"
                            : "SELECT * FROM company_mcp_oauth_codes WHERE code_hash=? AND key_id=? AND client_id IS NULL AND expires_at>?"
                    )
                    .get(tokenHash(code), client, Date.now()) as
                    | { key_id: string; redirect_uri: string; challenge: string }
                    | undefined
                if (
                    !saved ||
                    body.get("redirect_uri") !== saved.redirect_uri ||
                    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
                    Buffer.from(tokenHash(verifier), "hex").toString("base64url") !== saved.challenge
                )
                    throw new CompanyError(400, "Invalid or expired OAuth code.")
                if (dynamic) principal = access.principal(saved.key_id, settings.policy)
                db.prepare("DELETE FROM company_mcp_oauth_codes WHERE code_hash=?").run(tokenHash(code))
            } else if (body.get("grant_type") === "refresh_token") {
                if (dynamic) {
                    const saved = db
                        .prepare("SELECT key_id FROM company_mcp_oauth_tokens WHERE refresh_hash=? AND client_id=?")
                        .get(tokenHash(body.get("refresh_token") ?? ""), client) as { key_id: string } | undefined
                    if (!saved) throw new CompanyError(400, "Invalid or expired refresh token.")
                    principal = access.principal(saved.key_id, settings.policy)
                }
                const removed = db
                    .prepare("DELETE FROM company_mcp_oauth_tokens WHERE refresh_hash=? AND key_id=?")
                    .run(tokenHash(body.get("refresh_token") ?? ""), principal!.key.id)
                if (!removed.changes) throw new CompanyError(400, "Invalid or expired refresh token.")
                if (dynamic)
                    db.prepare("INSERT INTO company_mcp_used_refresh VALUES(?,?,?)").run(
                        tokenHash(body.get("refresh_token") ?? ""),
                        principal!.key.id,
                        client
                    )
            } else throw new CompanyError(400, "Unsupported OAuth grant.")
            if (dynamic && (principal!.key.connection_type !== "oauth" || principal!.key.oauth_client_id !== client))
                throw new CompanyError(401, "Invalid OAuth client.")
            if (dynamic) access.limitRequests(principal!)
            const token = newToken("lv_oauth_"),
                refresh = newToken("lv_refresh_"),
                expires = Math.min(Date.now() + 900000, principal!.key.expires_at)
            db.prepare(
                "INSERT INTO company_mcp_oauth_tokens(token_hash,refresh_hash,key_id,expires_at,client_id) VALUES(?,?,?,?,?)"
            ).run(tokenHash(token), tokenHash(refresh), principal!.key.id, expires, dynamic ? client : null)
            db.exec("COMMIT")
            return Response.json(
                {
                    access_token: token,
                    token_type: "Bearer",
                    expires_in: Math.max(1, Math.floor((expires - Date.now()) / 1000)),
                    refresh_token: refresh,
                    scope: MCP_SCOPE
                },
                { headers: mcpHeaders }
            )
        } catch (error) {
            db.exec("ROLLBACK")
            throw error
        }
    } catch (error) {
        if (clientValidated && error instanceof CompanyError && error.status === 401)
            return fail(new CompanyError(400, "Invalid or expired OAuth grant."), "invalid_grant")
        return fail(
            error,
            error instanceof CompanyError && error.status === 401
                ? "invalid_client"
                : error instanceof CompanyError && /Invalid or expired/.test(error.message)
                  ? "invalid_grant"
                  : "invalid_request"
        )
    }
}
