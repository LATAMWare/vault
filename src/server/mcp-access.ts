import { createHash, randomBytes, randomUUID } from "node:crypto"
import { CompanyError, type CompanyStore } from "./company-store"
import { isAllowedIdentity, type AccessPolicy } from "./access-policy"
import type { CompanyUser, McpConnection } from "../interfaces/company"

export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex")
export const newToken = (prefix: string) => prefix + randomBytes(32).toString("base64url")
type KeyRow = {
    id: string
    user_id: string
    name: string
    prefix: string
    all_vaults: number
    can_write: number
    created_at: number
    expires_at: number
    last_used_at: number | null
    revoked_at: number | null
    redirect_uri: string | null
    issued_email: string
    workspace_domain: string | null
    connection_type: "key" | "oauth"
    oauth_client_id: string | null
}
export type McpPrincipal = { actor: CompanyUser; key: KeyRow }

export class McpAccess {
    constructor(readonly store: CompanyStore) {}
    list(actor: CompanyUser): McpConnection[] {
        return (
            this.store.db
                .prepare("SELECT * FROM company_mcp_keys WHERE user_id=? ORDER BY created_at DESC")
                .all(actor.id) as KeyRow[]
        ).map((row) => ({
            id: row.id,
            name: row.name,
            prefix: row.prefix,
            allVaults: Boolean(row.all_vaults),
            canWrite: Boolean(row.can_write),
            vaultIds: (
                this.store.db.prepare("SELECT vault_id FROM company_mcp_scopes WHERE key_id=?").all(row.id) as {
                    vault_id: string
                }[]
            ).map((v) => v.vault_id),
            createdAt: row.created_at,
            expiresAt: row.connection_type === "oauth" ? null : row.expires_at,
            lastUsedAt: row.last_used_at,
            revokedAt: row.revoked_at,
            redirectUri: row.redirect_uri,
            kind: row.connection_type
        }))
    }
    create(
        actor: CompanyUser,
        input: {
            name?: unknown
            allVaults?: unknown
            canWrite?: unknown
            vaultIds?: unknown
            days?: unknown
            redirectUri?: unknown
        },
        origin: string,
        oauthClientId?: string
    ) {
        const name = typeof input.name === "string" ? input.name.trim() : ""
        if (
            !name ||
            name.length > 80 ||
            typeof input.allVaults !== "boolean" ||
            typeof input.canWrite !== "boolean" ||
            !Number.isInteger(input.days) ||
            ![7, 30, 90].includes(Number(input.days)) ||
            !Array.isArray(input.vaultIds) ||
            input.vaultIds.length > 100 ||
            input.vaultIds.some((v) => typeof v !== "string")
        )
            throw new CompanyError(400, "Check the MCP connection settings.")
        const vaultIds = [...new Set(input.vaultIds as string[])]
        if (!input.allVaults && !vaultIds.length) throw new CompanyError(400, "Select at least one vault.")
        const available = this.store.listVaults(actor)
        if (vaultIds.some((id) => !available.some((v) => v.id === id)))
            throw new CompanyError(403, "You do not have permission for this action.")
        let redirect: string | null = null
        if (input.redirectUri) {
            try {
                if (typeof input.redirectUri !== "string" || input.redirectUri.length > 2000) throw new Error()
                const url = new URL(input.redirectUri),
                    local = new URL(origin).protocol === "http:"
                if (
                    url.username ||
                    url.password ||
                    url.hash ||
                    (url.protocol !== "https:" &&
                        !(
                            local &&
                            url.protocol === "http:" &&
                            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
                        ))
                )
                    throw new Error()
                redirect = url.href
            } catch {
                throw new CompanyError(400, "Enter the exact HTTPS OAuth callback URL provided by your client.")
            }
        }
        const db = this.store.db
        const ownTransaction = !db.isTransaction
        if (ownTransaction) db.exec("BEGIN IMMEDIATE")
        try {
            const count = db
                .prepare(
                    "SELECT count(*) n FROM company_mcp_keys WHERE user_id=? AND revoked_at IS NULL AND expires_at>?"
                )
                .get(actor.id, Date.now()) as { n: number }
            if (count.n >= 20) throw new CompanyError(400, "Revoke an existing connection before creating another one.")
            const id = randomUUID(),
                secret = newToken("lv_mcp_"),
                now = Date.now(),
                expiresAt = oauthClientId ? Number.MAX_SAFE_INTEGER : now + Number(input.days) * 86400000
            db.prepare(
                `INSERT INTO company_mcp_keys(id,user_id,name,token_hash,prefix,all_vaults,can_write,created_at,expires_at,redirect_uri,issued_email,workspace_domain,connection_type,oauth_client_id)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
            ).run(
                id,
                actor.id,
                name,
                tokenHash(secret),
                oauthClientId ? "OAuth" : secret.slice(0, 15),
                Number(input.allVaults),
                Number(input.canWrite),
                now,
                expiresAt,
                redirect,
                actor.email,
                actor.workspaceDomain ?? null,
                oauthClientId ? "oauth" : "key",
                oauthClientId ?? null
            )
            if (!input.allVaults)
                for (const vaultId of vaultIds)
                    db.prepare("INSERT INTO company_mcp_scopes(key_id,vault_id) VALUES(?,?)").run(id, vaultId)
            this.store.auditAccess(actor, "mcp.key_created", name)
            if (ownTransaction) db.exec("COMMIT")
            return { connection: this.list(actor).find((v) => v.id === id)!, secret }
        } catch (error) {
            if (ownTransaction) db.exec("ROLLBACK")
            throw error
        }
    }
    revoke(actor: CompanyUser, id: string) {
        const row = this.store.db
            .prepare("SELECT name FROM company_mcp_keys WHERE id=? AND user_id=?")
            .get(id, actor.id) as { name: string } | undefined
        if (!row) throw new CompanyError(404, "Connection not found.")
        this.store.db.exec("BEGIN IMMEDIATE")
        try {
            this.store.db
                .prepare("UPDATE company_mcp_keys SET revoked_at=coalesce(revoked_at,?) WHERE id=?")
                .run(Date.now(), id)
            this.store.db.prepare("DELETE FROM company_mcp_oauth_tokens WHERE key_id=?").run(id)
            this.store.auditAccess(actor, "mcp.key_revoked", row.name)
            this.store.db.exec("COMMIT")
        } catch (error) {
            this.store.db.exec("ROLLBACK")
            throw error
        }
    }
    principal(id: string, policy: AccessPolicy): McpPrincipal {
        const key = this.store.db.prepare("SELECT * FROM company_mcp_keys WHERE id=?").get(id) as KeyRow | undefined
        const user =
            key &&
            (this.store.db.prepare("SELECT * FROM company_users WHERE id=?").get(key.user_id) as
                | { id: string; email: string; disabled: number; revoked_at: number }
                | undefined)
        if (
            !key ||
            !user ||
            key.revoked_at !== null ||
            key.expires_at <= Date.now() ||
            user.disabled ||
            key.created_at <= user.revoked_at ||
            user.email !== key.issued_email ||
            !isAllowedIdentity(
                {
                    sub: user.id,
                    email: user.email,
                    email_verified: true,
                    ...(key.workspace_domain ? { hd: key.workspace_domain } : {})
                },
                policy
            )
        )
            throw new CompanyError(401, "MCP access is invalid, expired or revoked.")
        return {
            key,
            actor: { id: user.id, email: user.email, isAdmin: false, mcp: { keyId: key.id, connection: key.name } }
        }
    }
    authenticate(secret: string, policy: AccessPolicy): McpPrincipal {
        if (secret.length > 200) throw new CompanyError(401, "MCP access is invalid, expired or revoked.")
        let row: { id: string } | undefined
        if (/^lv_mcp_[A-Za-z0-9_-]{43}$/.test(secret))
            row = this.store.db
                .prepare("SELECT id FROM company_mcp_keys WHERE token_hash=? AND connection_type='key'")
                .get(tokenHash(secret)) as { id: string } | undefined
        else if (/^lv_oauth_[A-Za-z0-9_-]{43}$/.test(secret))
            row = this.store.db
                .prepare("SELECT key_id id FROM company_mcp_oauth_tokens WHERE token_hash=? AND expires_at>?")
                .get(tokenHash(secret), Date.now()) as { id: string } | undefined
        if (!row) throw new CompanyError(401, "MCP access is invalid, expired or revoked.")
        const principal = this.principal(row.id, policy)
        this.limitRequests(principal)
        return principal
    }
    limitRequests(principal: McpPrincipal) {
        const minute = Math.floor(Date.now() / 60000)
        const allowed = this.store.db
            .prepare(
                `UPDATE company_mcp_keys SET request_count=CASE WHEN request_minute=? THEN request_count+1 ELSE 1 END,
            request_minute=?,last_used_at=? WHERE id=? AND (request_minute<>? OR request_count<120)`
            )
            .run(minute, minute, Date.now(), principal.key.id, minute)
        if (!allowed.changes) throw new CompanyError(429, "Too many MCP requests. Try again in a minute.")
    }
    authorize(principal: McpPrincipal, vaultId?: string, write = false, createVault = false) {
        // Never rely on a prior initialize, session ID, or the model's claims.
        const row = this.store.db
            .prepare("SELECT revoked_at,expires_at,can_write FROM company_mcp_keys WHERE id=?")
            .get(principal.key.id) as { revoked_at: number | null; expires_at: number; can_write: number } | undefined
        const user = this.store.db
            .prepare("SELECT disabled,revoked_at FROM company_users WHERE id=?")
            .get(principal.actor.id) as { disabled: number; revoked_at: number } | undefined
        if (
            !row ||
            row.revoked_at !== null ||
            row.expires_at <= Date.now() ||
            !user ||
            user.disabled ||
            principal.key.created_at <= user.revoked_at
        )
            throw new CompanyError(401, "MCP access is invalid, expired or revoked.")
        if ((write && !row.can_write) || (createVault && !principal.key.all_vaults))
            throw new CompanyError(403, "This connection does not allow that action.")
        if (vaultId) {
            if (
                !principal.key.all_vaults &&
                !this.store.db
                    .prepare("SELECT 1 FROM company_mcp_scopes WHERE key_id=? AND vault_id=?")
                    .get(principal.key.id, vaultId)
            )
                throw new CompanyError(403, "This vault is outside this connection's permissions.")
            const member = this.store.db
                .prepare("SELECT role FROM company_members WHERE vault_id=? AND user_id=?")
                .get(vaultId, principal.actor.id) as { role: string } | undefined
            if (!member || (write && !["owner", "admin", "editor"].includes(member.role)))
                throw new CompanyError(403, "You do not have permission for this action.")
        }
    }
    vaults(principal: McpPrincipal) {
        this.authorize(principal)
        const allowed = new Set(
            (
                this.store.db
                    .prepare("SELECT vault_id FROM company_mcp_scopes WHERE key_id=?")
                    .all(principal.key.id) as { vault_id: string }[]
            ).map((v) => v.vault_id)
        )
        return this.store.listVaults(principal.actor).filter((v) => principal.key.all_vaults || allowed.has(v.id))
    }
}
