export type VaultRole = "owner" | "admin" | "editor" | "reader"
export interface CompanyUser {
    id: string
    email: string
    isAdmin: boolean
    workspaceDomain?: string
    mcp?: { keyId: string; connection: string }
}
export interface CompanyVault {
    id: string
    name: string
    role: VaultRole
    version: number
    updatedAt: number
    itemCount: number
}
export interface ItemContent {
    kind: "password" | "note"
    title: string
    username: string
    password: string
    url: string
    notes: string
}
export interface CompanyItem extends ItemContent {
    id: string
    version: number
    updatedAt: number
    pinned: boolean
}
export interface VaultDetail extends CompanyVault {
    items: CompanyItem[]
}
export interface CompanyMember {
    id: string
    email: string
    role: VaultRole
    pending: boolean
}
export interface AuditEntry {
    id: number
    action: string
    actor: string
    target: string
    targetUnavailable?: boolean
    createdAt: number
    source?: "web" | "mcp"
    keyId?: string | null
    connection?: string | null
}

export interface McpConnection {
    id: string
    name: string
    prefix: string
    allVaults: boolean
    canWrite: boolean
    vaultIds: string[]
    createdAt: number
    expiresAt: number | null
    lastUsedAt: number | null
    revokedAt: number | null
    redirectUri: string | null
    kind?: "key" | "oauth"
}
