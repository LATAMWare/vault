import { useEffect, useId, useRef, useState } from "react"
import { companyApi, CompanyApiError } from "@logic/company-client"
import { useI18n } from "@logic/i18n"
import type { McpConnection, CompanyVault } from "../../interfaces/company"
import McpPermissions from "./mcp-permissions"

export default function McpConnections({ vaults }: { vaults: CompanyVault[] }) {
    const { t, language } = useI18n(),
        id = useId()
    const [connections, setConnections] = useState<McpConnection[]>([]),
        [loading, setLoading] = useState(true),
        [busy, setBusy] = useState(false),
        [error, setError] = useState("")
    const [method, setMethod] = useState("oauth"),
        [advanced, setAdvanced] = useState(false)
    const [name, setName] = useState(""),
        [allVaults, setAllVaults] = useState(false),
        [canWrite, setCanWrite] = useState(false),
        [selected, setSelected] = useState<string[]>([]),
        [days, setDays] = useState(30),
        [callback, setCallback] = useState("")
    const [created, setCreated] = useState<{ connection: McpConnection; secret: string } | null>(null),
        [copied, setCopied] = useState(""),
        [revoke, setRevoke] = useState<string | null>(null)
    const endpoint = typeof window === "undefined" ? "" : window.location.origin + "/api/mcp"
    const secretHeading = useRef<HTMLHeadingElement>(null)
    useEffect(() => {
        if (created) secretHeading.current?.focus()
    }, [created])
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
    const copy = async (value: string, label: string) => {
        try {
            await navigator.clipboard.writeText(value)
            setCopied(label)
        } catch {
            setError("Could not copy. Please retry.")
        }
    }
    const create = async () => {
        if (busy) return
        setBusy(true)
        setError("")
        setCopied("")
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
                    redirectUri: advanced ? callback.trim() || undefined : undefined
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
    const revokeKey = async (connectionId: string) => {
        if (busy) return
        setBusy(true)
        setError("")
        try {
            await companyApi(`/me/mcp-connections/${encodeURIComponent(connectionId)}`, "DELETE")
            setConnections((current) =>
                current.map((c) => (c.id === connectionId ? { ...c, revokedAt: Date.now() } : c))
            )
            if (created?.connection.id === connectionId) setCreated(null)
            setRevoke(null)
        } catch (reason) {
            fail(reason)
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="cw-dialog-body cw-mcp-connections">
            <p className="cw-dialog-description">
                {t(
                    "Connect an assistant with access only to the vaults you choose. Every MCP action is recorded under your account."
                )}
            </p>
            <fieldset className="cw-mcp-fieldset">
                <legend>{t("Connection method")}</legend>
                <div className="cw-mcp-choice-grid">
                    <label className="cw-mcp-choice" htmlFor={id + "oauth"}>
                        <input
                            id={id + "oauth"}
                            type="radio"
                            name="connectionMethod"
                            value="oauth"
                            checked={method === "oauth"}
                            onChange={() => setMethod("oauth")}
                        />
                        <span>
                            <strong>{t("Automatic OAuth")}</strong>
                            <small>{t("Connect with a URL. No key to copy.")}</small>
                        </span>
                    </label>
                    <label className="cw-mcp-choice" htmlFor={id + "key"}>
                        <input
                            id={id + "key"}
                            type="radio"
                            name="connectionMethod"
                            value="key"
                            checked={method === "key"}
                            onChange={() => setMethod("key")}
                        />
                        <span>
                            <strong>{t("Manual key")}</strong>
                            <small>{t("For clients that use a bearer token.")}</small>
                        </span>
                    </label>
                </div>
            </fieldset>
            {error && (
                <p role="alert" className="cw-danger-text">
                    {t(error)}
                </p>
            )}
            {created ? (
                <section className="cw-mcp-secret" aria-label={t("New MCP key")}>
                    <h3 tabIndex={-1} ref={secretHeading}>
                        {t("Copy your key now")}
                    </h3>
                    <p>
                        {t(
                            "This key is shown only once. Store it in your client’s secret settings, never in a chat message. Revoking it stops direct and OAuth access immediately."
                        )}
                    </p>
                    <label className="cw-field" htmlFor={id + "secret"}>
                        <span>{t("Secret key")}</span>
                        <input
                            id={id + "secret"}
                            className="cw-input"
                            readOnly
                            type="password"
                            autoComplete="off"
                            value={created.secret}
                            onFocus={(event) => event.currentTarget.select()}
                        />
                    </label>
                    {created.connection.redirectUri && (
                        <p>
                            {t("OAuth client ID")}: <code>{created.connection.id}</code>.{" "}
                            {t("Use the key as the OAuth client secret.")}
                        </p>
                    )}
                    <div className="cw-mcp-actions">
                        <button
                            type="button"
                            className="cw-button cw-button-primary"
                            onClick={() => void copy(created.secret, "key")}
                        >
                            {t(copied === "key" ? "Copied" : "Copy key")}
                        </button>
                        <button
                            type="button"
                            className="cw-button"
                            onClick={() => {
                                setCreated(null)
                                setCopied("")
                            }}
                        >
                            {t("I saved the key")}
                        </button>
                    </div>
                </section>
            ) : method === "oauth" ? (
                <section className="cw-mcp-connect-guide" aria-labelledby={id + "connect-title"}>
                    <h3 id={id + "connect-title"}>{t("Connect your assistant")}</h3>
                    <ol className="cw-mcp-steps">
                        <li>{t("In your assistant, add a new MCP connector with this address.")}</li>
                        <li>{t("Choose OAuth and sign in with your Google account in Vault.")}</li>
                        <li>{t("Review the destination, choose vaults and approve the permissions.")}</li>
                    </ol>
                    <label className="cw-field" htmlFor={id + "endpoint"}>
                        <span>{t("MCP endpoint")}</span>
                    </label>
                    <div className="cw-mcp-endpoint">
                        <input
                            id={id + "endpoint"}
                            className="cw-input"
                            readOnly
                            value={endpoint}
                            onFocus={(event) => event.currentTarget.select()}
                        />
                        <button type="button" className="cw-button" onClick={() => void copy(endpoint, "endpoint")}>
                            <i className="ti ti-copy" aria-hidden="true" />
                            {t(copied === "endpoint" ? "Copied" : "Copy address")}
                        </button>
                    </div>
                    <p className="cw-mcp-notice">
                        <i className="ti ti-refresh" aria-hidden="true" />
                        {t(
                            "OAuth access renews automatically. Revoke the connection whenever you want to disconnect the assistant."
                        )}
                    </p>
                </section>
            ) : (
                <form
                    className="cw-mcp-key-form"
                    aria-labelledby={id + "key-title"}
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (!allVaults && !selected.length) {
                            setError("Select at least one vault.")
                            event.currentTarget.querySelector<HTMLInputElement>('input[name="vault"]')?.focus()
                            return
                        }
                        void create()
                    }}
                >
                    <h3 id={id + "key-title"}>{t("Create an access key")}</h3>
                    <label className="cw-field" htmlFor={id + "name"}>
                        <span>{t("Connection name (required)")}</span>
                        <input
                            id={id + "name"}
                            name="name"
                            className="cw-input"
                            required
                            maxLength={80}
                            placeholder="Grok Bot / Dot / ChatGPT"
                            value={name}
                            onChange={(event) => setName(event.currentTarget.value)}
                        />
                    </label>
                    <McpPermissions
                        vaults={vaults}
                        allVaults={allVaults}
                        setAllVaults={setAllVaults}
                        canWrite={canWrite}
                        setCanWrite={setCanWrite}
                        selected={selected}
                        setSelected={(value) => {
                            setSelected(value)
                            setError("")
                        }}
                    />
                    <fieldset className="cw-mcp-fieldset">
                        <legend>{t("Key expiration")}</legend>
                        <div className="cw-mcp-duration">
                            {[7, 30, 90].map((d) => (
                                <label className="cw-mcp-choice" htmlFor={id + "days" + d} key={d}>
                                    <input
                                        id={id + "days" + d}
                                        type="radio"
                                        name="days"
                                        value={d}
                                        checked={days === d}
                                        onChange={() => setDays(d)}
                                    />
                                    <span>{t("{{days}} days", { days: d })}</span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <button
                        type="button"
                        className="cw-mcp-disclosure"
                        aria-expanded={advanced}
                        aria-controls={id + "advanced"}
                        onClick={() => setAdvanced(!advanced)}
                    >
                        <i className={"ti ti-chevron-" + (advanced ? "up" : "down")} aria-hidden="true" />
                        {t("Configure OAuth manually")}
                    </button>
                    <div id={id + "advanced"} className="cw-mcp-advanced" hidden={!advanced}>
                        <p className="cw-mcp-hint">
                            {t("Only for clients that require a preconfigured OAuth client ID and secret.")}
                        </p>
                        <label className="cw-field" htmlFor={id + "callback"}>
                            <span>{t("OAuth callback URL (optional)")}</span>
                            <input
                                id={id + "callback"}
                                name="redirectUri"
                                className="cw-input"
                                type="url"
                                maxLength={2000}
                                value={callback}
                                autoCapitalize="none"
                                spellCheck={false}
                                onChange={(event) => setCallback(event.currentTarget.value)}
                            />
                        </label>
                    </div>
                    <div className="cw-mcp-actions">
                        <button type="submit" className="cw-button cw-button-primary" disabled={busy}>
                            {t(busy ? "Creating connection..." : "Create connection")}
                        </button>
                    </div>
                </form>
            )}
            <p className="cw-mcp-copy-status" role="status">
                {copied ? t("Copied") : ""}
            </p>
            <section className="cw-mcp-connections-list" aria-labelledby={id + "connections-title"} aria-busy={loading}>
                <h3 id={id + "connections-title"}>{t("Your connections")}</h3>
                {loading ? (
                    <p role="status">{t("Loading…")}</p>
                ) : !connections.length ? (
                    <div className="cw-mcp-empty">
                        <i className="ti ti-plug" aria-hidden="true" />
                        <p>{t("No assistants connected yet.")}</p>
                        <span>
                            {t("After you approve a connection, it appears here so you can review or revoke it.")}
                        </span>
                    </div>
                ) : (
                    <ul className="cw-mcp-list">
                        {connections.map((connection) => {
                            const active =
                                !connection.revokedAt &&
                                (connection.expiresAt === null || connection.expiresAt > Date.now())
                            return (
                                <li key={connection.id}>
                                    <div className="cw-mcp-connection-heading">
                                        <strong>{connection.name}</strong>
                                        <span className="cw-role" data-active={active}>
                                            {t(active ? "Active" : connection.revokedAt ? "Revoked" : "Expired")}
                                        </span>
                                    </div>
                                    <p>
                                        {t(connection.kind === "oauth" ? "Automatic OAuth" : "Manual key")} ·{" "}
                                        {t(connection.canWrite ? "Read and create" : "Read only")}
                                    </p>
                                    <p>
                                        {connection.allVaults
                                            ? t("All your vaults, including future access")
                                            : connection.vaultIds
                                                  .map(
                                                      (vaultId) =>
                                                          vaults.find((v) => v.id === vaultId)?.name ??
                                                          t("Unavailable vault")
                                                  )
                                                  .join(", ") || t("Selected vaults only")}
                                    </p>
                                    <p>
                                        {connection.expiresAt === null
                                            ? t("Until you revoke it")
                                            : `${t("Expires")}: ${new Date(connection.expiresAt).toLocaleDateString(language)}`}
                                        {connection.kind !== "oauth" && (
                                            <>
                                                {" "}
                                                · <code>{connection.prefix}…</code>
                                            </>
                                        )}
                                    </p>
                                    {connection.kind === "oauth" && connection.redirectUri && (
                                        <p>
                                            {t("Authorization destination")}:{" "}
                                            <strong>{new URL(connection.redirectUri).host}</strong>
                                        </p>
                                    )}
                                    {connection.lastUsedAt && (
                                        <p>
                                            {t("Last used")}: {new Date(connection.lastUsedAt).toLocaleString(language)}
                                        </p>
                                    )}
                                    {active &&
                                        (revoke === connection.id ? (
                                            <div
                                                className="cw-mcp-revoke"
                                                role="group"
                                                aria-label={t("Confirm revocation")}
                                            >
                                                <p>
                                                    {t(
                                                        "This disconnects the bot immediately. Reconnect it with a new key if needed."
                                                    )}
                                                </p>
                                                <div className="cw-mcp-actions">
                                                    <button
                                                        type="button"
                                                        className="cw-button cw-danger-text"
                                                        disabled={busy}
                                                        onClick={() => void revokeKey(connection.id)}
                                                    >
                                                        {t("Confirm revocation")}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="cw-button"
                                                        disabled={busy}
                                                        onClick={() => setRevoke(null)}
                                                    >
                                                        {t("Cancel")}
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                className="cw-button cw-mcp-revoke-trigger"
                                                disabled={busy}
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
        </div>
    )
}
