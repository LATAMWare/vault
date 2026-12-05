import { useEffect, useId, useState } from "react"
import { detectLanguage, setLanguage, useI18n } from "@logic/i18n"
import McpPermissions from "./mcp-permissions"

export default function McpConsent({
    error,
    requestId,
    name,
    allVaults,
    canWrite,
    vaults,
    dynamic = false,
    destination = "",
    email = ""
}: {
    error: string
    requestId: string
    name: string
    allVaults: boolean
    canWrite: boolean
    vaults: { id: string; name: string }[]
    dynamic?: boolean
    destination?: string
    email?: string
}) {
    const { t } = useI18n(),
        id = useId()
    useEffect(() => {
        void setLanguage(detectLanguage(), false)
    }, [])
    const [all, setAll] = useState(allVaults),
        [write, setWrite] = useState(canWrite),
        [selected, setSelected] = useState<string[]>([]),
        [validation, setValidation] = useState("")
    return (
        <main className="cw-oauth">
            <section className="cw-dialog-panel">
                <header className="cw-oauth-heading">
                    <i className="ti ti-plug-connected" aria-hidden="true" />
                    <h1>{t("Authorize MCP connection")}</h1>
                    {!error && (
                        <p>
                            <strong>{name}</strong> {t("wants to connect to your Vault account.")}
                        </p>
                    )}
                </header>
                <div className="cw-form">
                    {error ? (
                        <p role="alert">{t(error)}</p>
                    ) : (
                        <>
                            <dl className="cw-oauth-identity">
                                <div>
                                    <dt>{t("Your account")}</dt>
                                    <dd>{email}</dd>
                                </div>
                                <div>
                                    <dt>{t("Authorization destination")}</dt>
                                    <dd>{destination}</dd>
                                </div>
                            </dl>
                            <p className="cw-mcp-hint">
                                {t("The app name is supplied by the client. Check the destination before approving.")}
                            </p>
                            <form
                                aria-labelledby={id}
                                method="post"
                                action="/api/mcp/oauth/consent"
                                onSubmit={(event) => {
                                    const submitter = (event.nativeEvent as SubmitEvent)
                                        .submitter as HTMLButtonElement | null
                                    if (dynamic && submitter?.value === "allow" && !all && !selected.length) {
                                        event.preventDefault()
                                        setValidation("Select at least one vault.")
                                        event.currentTarget
                                            .querySelector<HTMLInputElement>('input[name="vault"]')
                                            ?.focus()
                                    }
                                }}
                            >
                                <h2 id={id} className="cw-mcp-section-title">
                                    {t("Review permissions")}
                                </h2>
                                <input type="hidden" name="request" value={requestId} />
                                {dynamic ? (
                                    <McpPermissions
                                        vaults={vaults}
                                        allVaults={all}
                                        setAllVaults={setAll}
                                        canWrite={write}
                                        setCanWrite={setWrite}
                                        selected={selected}
                                        setSelected={(value) => {
                                            setSelected(value)
                                            setValidation("")
                                        }}
                                    />
                                ) : (
                                    <>
                                        <p>
                                            {t(
                                                allVaults
                                                    ? "All your vaults, including future access"
                                                    : "Selected vaults only"
                                            )}
                                        </p>
                                        {!allVaults && (
                                            <ul>
                                                {vaults.map((v) => (
                                                    <li key={v.id}>{v.name}</li>
                                                ))}
                                            </ul>
                                        )}
                                        <p>
                                            {t(
                                                canWrite
                                                    ? "Can read credentials and create passwords. With all-vaults access, can also create vaults."
                                                    : "Can read credentials. Cannot create passwords or vaults."
                                            )}
                                        </p>
                                    </>
                                )}
                                {validation && (
                                    <p className="cw-danger-text" role="alert">
                                        {t(validation)}
                                    </p>
                                )}
                                {dynamic && (
                                    <p className="cw-mcp-notice">
                                        <i className="ti ti-refresh" aria-hidden="true" />
                                        {t(
                                            "Access renews automatically until you revoke the connection. You can disconnect it at any time in MCP connections."
                                        )}
                                    </p>
                                )}
                                <p className="cw-mcp-hint">
                                    {t("All MCP actions are recorded as bot activity under your account.")}
                                </p>
                                <div className="cw-form-foot">
                                    <button
                                        className="cw-button"
                                        type="submit"
                                        name="decision"
                                        value="deny"
                                        formNoValidate
                                    >
                                        {t("Cancel")}
                                    </button>
                                    <button
                                        className="cw-button cw-button-primary"
                                        type="submit"
                                        name="decision"
                                        value="allow"
                                    >
                                        {t("Authorize connection")}
                                    </button>
                                </div>
                            </form>
                        </>
                    )}
                </div>
            </section>
        </main>
    )
}
