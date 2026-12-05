import { useId } from "react"
import { useI18n } from "@logic/i18n"

export default function McpPermissions({
    vaults,
    allVaults,
    setAllVaults,
    canWrite,
    setCanWrite,
    selected,
    setSelected
}: {
    vaults: { id: string; name: string }[]
    allVaults: boolean
    setAllVaults: (value: boolean) => void
    canWrite: boolean
    setCanWrite: (value: boolean) => void
    selected: string[]
    setSelected: (value: string[]) => void
}) {
    const { t } = useI18n(),
        id = useId()
    return (
        <div className="cw-mcp-permissions">
            <fieldset className="cw-mcp-fieldset">
                <legend>{t("Vault access")}</legend>
                <div className="cw-mcp-choice-grid">
                    <label className="cw-mcp-choice" htmlFor={id + "selected"}>
                        <input
                            id={id + "selected"}
                            type="radio"
                            name="vaultAccess"
                            value="selected"
                            checked={!allVaults}
                            onChange={() => setAllVaults(false)}
                        />
                        <span>
                            <strong>{t("Choose vaults")}</strong>
                            <small>{t("Only the vaults you select below.")}</small>
                        </span>
                    </label>
                    <label className="cw-mcp-choice" htmlFor={id + "all"}>
                        <input
                            id={id + "all"}
                            type="radio"
                            name="vaultAccess"
                            value="all"
                            checked={allVaults}
                            onChange={() => setAllVaults(true)}
                        />
                        <span>
                            <strong>{t("All my vaults")}</strong>
                            <small>{t("Includes vaults you join in the future.")}</small>
                        </span>
                    </label>
                </div>
                {!allVaults && (
                    <div className="cw-mcp-vault-picker" role="group" aria-label={t("Choose vaults")}>
                        {vaults.length ? (
                            vaults.map((vault) => (
                                <label key={vault.id} htmlFor={id + vault.id}>
                                    <input
                                        id={id + vault.id}
                                        type="checkbox"
                                        name="vault"
                                        value={vault.id}
                                        checked={selected.includes(vault.id)}
                                        onChange={(event) =>
                                            setSelected(
                                                event.currentTarget.checked
                                                    ? [...selected, vault.id]
                                                    : selected.filter((value) => value !== vault.id)
                                            )
                                        }
                                    />
                                    <span>{vault.name}</span>
                                </label>
                            ))
                        ) : (
                            <p>
                                {t(
                                    "Create or join a vault first, or choose all-vaults access to allow creating vaults."
                                )}
                            </p>
                        )}
                    </div>
                )}
            </fieldset>
            <fieldset className="cw-mcp-fieldset" aria-describedby={id + "permission-help"}>
                <legend>{t("What can this assistant do?")}</legend>
                <div className="cw-mcp-choice-grid">
                    <label className="cw-mcp-choice" htmlFor={id + "read"}>
                        <input
                            id={id + "read"}
                            type="radio"
                            name="permission"
                            value="read"
                            checked={!canWrite}
                            onChange={() => setCanWrite(false)}
                        />
                        <span>
                            <strong>{t("Read only")}</strong>
                            <small>{t("Read passwords, usernames and notes.")}</small>
                        </span>
                    </label>
                    <label className="cw-mcp-choice" htmlFor={id + "write"}>
                        <input
                            id={id + "write"}
                            type="radio"
                            name="permission"
                            value="create"
                            checked={canWrite}
                            onChange={() => setCanWrite(true)}
                        />
                        <span>
                            <strong>{t("Read and create")}</strong>
                            <small>{t("Also generate and save new passwords.")}</small>
                        </span>
                    </label>
                </div>
                <p id={id + "permission-help"} className="cw-mcp-hint">
                    {t(
                        allVaults && canWrite
                            ? "This connection can also create vaults owned by you."
                            : "Creating vaults requires all-vaults access and write permission. Shared-vault roles still apply."
                    )}
                </p>
            </fieldset>
        </div>
    )
}
