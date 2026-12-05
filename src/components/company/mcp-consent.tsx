import { useI18n } from "@logic/i18n"
export default function McpConsent({
    error,
    requestId,
    name,
    allVaults,
    canWrite,
    vaults
}: {
    error: string
    requestId: string
    name: string
    allVaults: boolean
    canWrite: boolean
    vaults: string[]
}) {
    const { t } = useI18n()
    return (
        <main className="cw-oauth">
            <section className="cw-dialog-panel">
                <header className="cw-dialog-header">
                    <h1>{t("Authorize MCP connection")}</h1>
                </header>
                <div className="cw-form">
                    {error ? (
                        <p role="alert">{t(error)}</p>
                    ) : (
                        <>
                            <p>
                                {t("Connection")}: <strong>{name}</strong>
                            </p>
                            <p>{t(allVaults ? "All your vaults, including future access" : "Selected vaults only")}</p>
                            {!allVaults && (
                                <ul>
                                    {vaults.map((v) => (
                                        <li key={v}>{v}</li>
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
                            <p>{t("All MCP actions are recorded as bot activity under your account.")}</p>
                            <form method="post" action="/api/mcp/oauth/consent">
                                <input type="hidden" name="request" value={requestId} />
                                <div className="cw-form-foot">
                                    <button className="cw-button" name="decision" value="deny">
                                        {t("Cancel")}
                                    </button>
                                    <button className="cw-button cw-button-primary" name="decision" value="allow">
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
