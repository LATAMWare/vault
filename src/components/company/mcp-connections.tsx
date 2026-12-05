import { useEffect, useState } from "react"
import { companyApi, CompanyApiError } from "@logic/company-client"
import { useI18n } from "@logic/i18n"
import type { McpConnection, CompanyVault } from "../../interfaces/company"

export default function McpConnections({ vaults }: { vaults: CompanyVault[] }) {
    const { t, language } = useI18n()
    const [connections, setConnections] = useState<McpConnection[]>([]),
        [loading, setLoading] = useState(true),
        [busy, setBusy] = useState(false),
        [error, setError] = useState("")
    const [name, setName] = useState(""),
        [allVaults, setAllVaults] = useState(false),
        [canWrite, setCanWrite] = useState(false),
        [selected, setSelected] = useState<string[]>([]),
        [days, setDays] = useState(30),
        [callback, setCallback] = useState("")
    const [created, setCreated] = useState<{ connection: McpConnection; secret: string } | null>(null),
        [copied, setCopied] = useState(false),
        [revoke, setRevoke] = useState<string | null>(null)
    const endpoint = typeof window === "undefined" ? "" : window.location.origin + "/api/mcp"
    const fail = (reason: unknown) => {
        if (reason instanceof CompanyApiError && reason.status === 401) {
            setCreated(null)
            setConnections([])
            window.location.replace("/login")
            return
        }
        setError(reason instanceof Error ? reason.message : "Could not complete the operation. Please retry.")
    }
    useEffect(() => {
        const controller = new AbortController()
        void companyApi<McpConnection[]>("/me/mcp-connections", "GET", undefined, controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) setConnections(data)
            })
            .catch((reason) => {
                if (!controller.signal.aborted) fail(reason)
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false)
            })
        return () => controller.abort()
    }, [])
    const create = async () => {
        if (busy) return
        setBusy(true)
        setError("")
        setCopied(false)
        try {
            const value = await companyApi<{ connection: McpConnection; secret: string }>(
                "/me/mcp-connections",
                "POST",
                {
                    name,
                    allVaults,
                    canWrite,
                    vaultIds: allVaults ? [] : selected,
                    days,
                    redirectUri: callback.trim() || undefined
                }
            )
            setCreated(value)
            setConnections((current) => [value.connection, ...current])
            setName("")
            setCallback("")
        } catch (reason) {
            fail(reason)
        } finally {
            setBusy(false)
        }
    }
    const revokeKey = async (id: string) => {
        if (busy) return
        setBusy(true)
        setError("")
        try {
            await companyApi(`/me/mcp-connections/${encodeURIComponent(id)}`, "DELETE")
            setConnections((current) => current.map((c) => (c.id === id ? { ...c, revokedAt: Date.now() } : c)))
            if (created?.connection.id === id) setCreated(null)
            setRevoke(null)
        } catch (reason) {
            fail(reason)
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="cw-dialog-body cw-mcp-connections" aria-busy={busy || loading}>
            <p className="cw-dialog-description">
                {t(
                    "Create a separate connection for each bot. Every MCP action is logged as bot activity under your account."
                )}
            </p>
            <label className="cw-field">
                <span>{t("MCP endpoint")}</span>
                <input
                    className="cw-input"
                    readOnly
                    value={endpoint}
                    onFocus={(event) => event.currentTarget.select()}
                />
            </label>
            {error && (
                <p role="alert" className="cw-danger-text">
                    {t(error)}
                </p>
            )}
            {created ? (
                <section className="cw-mcp-secret" aria-label={t("New MCP key")}>
                    <h3>{t("Copy your key now")}</h3>
                    <p>
                        {t(
                            "This key is shown only once. Store it in your client’s secret settings, never in a chat message. Revoking it stops direct and OAuth access immediately."
                        )}
                    </p>
                    <label className="cw-field">
                        <span>{t("Secret key")}</span>
                        <input
                            className="cw-input"
                            readOnly
                            type="password"
                            autoComplete="off"
                            value={created.secret}
                            onFocus={(event) => event.currentTarget.select()}
                        />
                    </label>
                    <button
                        className="cw-button cw-button-primary"
                        onClick={() =>
                            void navigator.clipboard
                                .writeText(created.secret)
                                .then(() => setCopied(true))
                                .catch(() => setError("Could not copy. Please retry."))
                        }
                    >
                        {t(copied ? "Copied" : "Copy key")}
                    </button>
                    {created.connection.redirectUri && (
                        <>
                            <p>
                                {t("OAuth client ID")}: <code>{created.connection.id}</code>
                            </p>
                            <p>
                                {t(
                                    "Use the key as the OAuth client secret. Authorization requires signing in to Vault and approving this connection."
                                )}
                            </p>
                        </>
                    )}
                    <button
                        className="cw-button"
                        onClick={() => {
                            setCreated(null)
                            setCopied(false)
                        }}
                    >
                        {t("I saved the key")}
                    </button>
                </section>
            ) : (
                <form
                    onSubmit={(event) => {
                        event.preventDefault()
                        void create()
                    }}
                >
                    <h3>{t("New connection")}</h3>
                    <label className="cw-field">
                        <span>{t("Connection name")}</span>
                        <input
                            className="cw-input"
                            required
                            maxLength={80}
                            placeholder="Grok Bot / Dot / ChatGPT"
                            value={name}
                            onChange={(event) => setName(event.currentTarget.value)}
                        />
                    </label>
                    <fieldset className="cw-mcp-scopes">
                        <legend>{t("Vault access")}</legend>
                        <label>
                            <input
                                type="checkbox"
                                checked={allVaults}
                                onChange={(event) => setAllVaults(event.currentTarget.checked)}
                            />
                            {t("All your vaults, including future access")}
                        </label>
                        {!allVaults &&
                            vaults.map((vault) => (
                                <label key={vault.id}>
                                    <input
                                        type="checkbox"
                                        checked={selected.includes(vault.id)}
                                        onChange={({ currentTarget: { checked } }) =>
                                            setSelected((current) =>
                                                checked
                                                    ? [...current, vault.id]
                                                    : current.filter((id) => id !== vault.id)
                                            )
                                        }
                                    />
                                    {vault.name}
                                </label>
                            ))}
                        {!allVaults && !vaults.length && (
                            <p>
                                {t(
                                    "Create or join a vault first, or choose all-vaults access to allow creating vaults."
                                )}
                            </p>
                        )}
                    </fieldset>
                    <label className="cw-mcp-toggle">
                        <input
                            type="checkbox"
                            checked={canWrite}
                            onChange={(event) => setCanWrite(event.currentTarget.checked)}
                        />
                        {t("Allow generating and saving passwords")}
                    </label>
                    <p className="cw-dialog-description">
                        {t(
                            allVaults && canWrite
                                ? "This connection can also create vaults owned by you."
                                : "Creating vaults requires all-vaults access and write permission. Shared-vault roles still apply."
                        )}
                    </p>
                    <label className="cw-field">
                        <span>{t("Key expiration")}</span>
                        <select
                            className="cw-input"
                            value={days}
                            onChange={(event) => setDays(Number(event.currentTarget.value))}
                        >
                            {[7, 30, 90].map((d) => (
                                <option key={d} value={d}>
                                    {t("{{days}} days", { days: d })}
                                </option>
                            ))}
                        </select>
                    </label>
                    <details className="cw-mcp-help">
                        <summary>{t("ChatGPT web / OAuth settings")}</summary>
                        <p>
                            {t(
                                "For ChatGPT web, copy its exact OAuth callback URL here before creating the connection. Then configure the generated client ID and key as the client secret. Clients that accept bearer tokens can use the key directly."
                            )}
                        </p>
                        <label className="cw-field">
                            <span>{t("OAuth callback URL (optional)")}</span>
                            <input
                                className="cw-input"
                                type="url"
                                maxLength={2000}
                                value={callback}
                                onChange={(event) => setCallback(event.currentTarget.value)}
                            />
                        </label>
                    </details>
                    <button
                        className="cw-button cw-button-primary"
                        disabled={busy || !name.trim() || (!allVaults && !selected.length)}
                    >
                        {t(busy ? "Creating connection..." : "Create connection")}
                    </button>
                </form>
            )}
            <section>
                <h3>{t("Your connections")}</h3>
                {loading ? (
                    <p role="status">{t("Loading…")}</p>
                ) : !connections.length ? (
                    <p>{t("No MCP connections yet.")}</p>
                ) : (
                    <ul className="cw-mcp-list">
                        {connections.map((connection) => {
                            const active = !connection.revokedAt && connection.expiresAt > Date.now()
                            return (
                                <li key={connection.id}>
                                    <div>
                                        <strong>{connection.name}</strong>
                                        <span className="cw-role">
                                            {t(active ? "Active" : connection.revokedAt ? "Revoked" : "Expired")}
                                        </span>
                                    </div>
                                    <p>
                                        {t(
                                            connection.allVaults
                                                ? "All your vaults, including future access"
                                                : "Selected vaults only"
                                        )}{" "}
                                        · {t(connection.canWrite ? "Read and create" : "Read only")}
                                    </p>
                                    <p>
                                        {t("Expires")}: {new Date(connection.expiresAt).toLocaleDateString(language)} ·{" "}
                                        <code>{connection.prefix}…</code>
                                    </p>
                                    {connection.redirectUri && (
                                        <p>
                                            {t("OAuth client ID")}: <code>{connection.id}</code>
                                        </p>
                                    )}
                                    {connection.lastUsedAt && (
                                        <p>
                                            {t("Last used")}: {new Date(connection.lastUsedAt).toLocaleString(language)}
                                        </p>
                                    )}
                                    {active &&
                                        (revoke === connection.id ? (
                                            <div role="group" aria-label={t("Confirm revocation")}>
                                                <p>
                                                    {t(
                                                        "This disconnects the bot immediately. Reconnect it with a new key if needed."
                                                    )}
                                                </p>
                                                <button
                                                    className="cw-button cw-danger-text"
                                                    disabled={busy}
                                                    onClick={() => void revokeKey(connection.id)}
                                                >
                                                    {t("Confirm revocation")}
                                                </button>
                                                <button
                                                    className="cw-button"
                                                    disabled={busy}
                                                    onClick={() => setRevoke(null)}
                                                >
                                                    {t("Cancel")}
                                                </button>
                                            </div>
                                        ) : (
                                            <button
                                                className="cw-button cw-danger-text"
                                                onClick={() => setRevoke(connection.id)}
                                            >
                                                {t("Revoke connection")}
                                            </button>
                                        ))}
                                </li>
                            )
                        })}
                    </ul>
                )}
            </section>
            <details className="cw-mcp-help">
                <summary>{t("How to connect a bot")}</summary>
                <ol>
                    <li>{t("Create a key with a name for this bot and the minimum vault access it needs.")}</li>
                    <li>
                        {t(
                            "Use Streamable HTTP with the MCP endpoint. Set Authorization: Bearer YOUR_KEY in the client’s secret settings."
                        )}
                    </li>
                    <li>
                        {t(
                            "Use list_vaults and list_items to find an entry, then read_password or read_username. With write permission, use create_password; create_vault also requires all-vaults access."
                        )}
                    </li>
                </ol>
            </details>
        </div>
    )
}
