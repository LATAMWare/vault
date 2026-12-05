import type { APIContext } from "astro"
import { randomUUID } from "node:crypto"
import { readAuthSettings } from "./auth"
import { CompanyError, getCompanyStore, type CompanyStore } from "./company-store"
import { newToken, tokenHash } from "./mcp-access"
import { boundedBody, mcpHeaders, MCP_SCOPE } from "./mcp-http"

export type RegisteredClient = {
    id: string
    name: string
    redirect_uris: string
    auth_method: "none" | "client_secret_post" | "client_secret_basic"
    secret_hash: string | null
    created_at: number
}
export const registeredClient = (store: CompanyStore, id: string) =>
    store.db.prepare("SELECT * FROM company_mcp_clients WHERE id=?").get(id) as RegisteredClient | undefined

// Registration describes software only. It never creates a user grant or reads a vault.
export async function registerClient(context: APIContext) {
    try {
        const settings = readAuthSettings()
        if (settings.mode !== "google") throw new CompanyError(503, "MCP requires Google company mode.")
        if (context.request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
            throw new CompanyError(415, "Send a JSON request.")
        let input
        try {
            input = JSON.parse(await boundedBody(context.request, 8192))
        } catch (error) {
            if (error instanceof CompanyError) throw error
            throw new CompanyError(400, "Invalid client metadata.")
        }
        if (!input || typeof input !== "object" || Array.isArray(input))
            throw new CompanyError(400, "Invalid client metadata.")
        const redirects = input.redirect_uris
        if (
            !Array.isArray(redirects) ||
            !redirects.length ||
            redirects.length > 10 ||
            redirects.some((uri) => {
                if (typeof uri !== "string" || uri.length > 2000) return true
                try {
                    const url = new URL(uri)
                    return Boolean(
                        url.username ||
                        url.password ||
                        url.hash ||
                        (url.protocol !== "https:" &&
                            !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
                    )
                } catch {
                    return true
                }
            })
        )
            throw new CompanyError(400, "Invalid OAuth redirect URIs.")
        const name = input.client_name ?? new URL(redirects[0]).host
        const method = input.token_endpoint_auth_method ?? "client_secret_basic"
        if (
            typeof name !== "string" ||
            !name.trim() ||
            name.length > 80 ||
            !["none", "client_secret_post", "client_secret_basic"].includes(method) ||
            (input.grant_types !== undefined &&
                (!Array.isArray(input.grant_types) ||
                    !input.grant_types.includes("authorization_code") ||
                    input.grant_types.some(
                        (v: unknown) => !["authorization_code", "refresh_token"].includes(String(v))
                    ))) ||
            (input.response_types !== undefined &&
                (!Array.isArray(input.response_types) ||
                    input.response_types.length !== 1 ||
                    input.response_types[0] !== "code")) ||
            (input.scope !== undefined && input.scope !== MCP_SCOPE)
        )
            throw new CompanyError(400, "Invalid client metadata.")
        const store = getCompanyStore(),
            db = store.db
        db.exec("BEGIN IMMEDIATE")
        try {
            const now = Date.now()
            db.prepare("DELETE FROM company_mcp_client_requests WHERE expires_at<=?").run(now)
            db.prepare(
                `DELETE FROM company_mcp_clients WHERE created_at<? AND NOT EXISTS
                (SELECT 1 FROM company_mcp_keys k WHERE k.oauth_client_id=company_mcp_clients.id)
                AND NOT EXISTS (SELECT 1 FROM company_mcp_client_requests r WHERE r.client_id=company_mcp_clients.id)`
            ).run(now - 7 * 86400000)
            const count = db
                .prepare("SELECT count(*) total,coalesce(sum(created_at>?),0) recent FROM company_mcp_clients")
                .get(now - 3600000) as { total: number; recent: number }
            if (count.total >= 2000 || count.recent >= 120)
                throw new CompanyError(429, "Too many client registrations. Retry later.")
            const id = randomUUID(),
                secret = method === "none" ? null : newToken("lv_client_")
            db.prepare("INSERT INTO company_mcp_clients VALUES(?,?,?,?,?,?)").run(
                id,
                name.trim(),
                JSON.stringify([...new Set(redirects)]),
                method,
                secret ? tokenHash(secret) : null,
                now
            )
            db.exec("COMMIT")
            return Response.json(
                {
                    client_id: id,
                    client_id_issued_at: Math.floor(now / 1000),
                    client_name: name.trim(),
                    redirect_uris: [...new Set(redirects)],
                    token_endpoint_auth_method: method,
                    grant_types: ["authorization_code", "refresh_token"],
                    response_types: ["code"],
                    scope: MCP_SCOPE,
                    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {})
                },
                { status: 201, headers: mcpHeaders }
            )
        } catch (error) {
            db.exec("ROLLBACK")
            throw error
        }
    } catch (error) {
        const status = error instanceof CompanyError ? error.status : 500
        return Response.json(
            {
                error:
                    error instanceof CompanyError && error.message === "Invalid OAuth redirect URIs."
                        ? "invalid_redirect_uri"
                        : "invalid_client_metadata",
                error_description: error instanceof CompanyError ? error.message : "Client registration failed."
            },
            { status, headers: { ...mcpHeaders, ...(status === 429 ? { "Retry-After": "3600" } : {}) } }
        )
    }
}
