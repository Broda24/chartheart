import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import {
  ApiError,
  deleteProviderCredentials,
  fetchProviderSettings,
  saveProviderCredentials,
  testProviderConnection,
  updateProviderControl,
  type ProviderSettingsResponse,
  type ProviderStatus,
  type VaultStatus,
} from "./api";

const STATE_LABELS: Record<ProviderStatus["state"], string> = {
  available: "Available",
  configured: "Configured",
  missing_credentials: "Missing credentials",
  missing_configuration: "Missing configuration",
  locked: "Vault locked",
};

const CATEGORY_LABELS: Record<ProviderStatus["category"], string> = {
  market_data: "Market data",
  macro: "Macro",
  sentiment: "Sentiment",
  news: "News",
  ai: "AI",
};

const AUTH_MODE_LABELS: Record<ProviderStatus["authMode"], string> = {
  public: "Keyless public",
  byok: "BYOK encrypted",
  optional_key: "Optional key",
};

const DELAY_TIER_LABELS: Record<"real-time" | "delayed" | "eod", string> = {
  "real-time": "Real-time",
  delayed: "Delayed",
  eod: "End of day",
};

const TEST_REASON_LABELS: Record<string, string> = {
  missing_credentials: "required credentials are missing",
  missing_configuration: "the provider Base URL is missing",
  invalid_credentials: "the provider rejected the credentials",
  rate_limited: "the provider is rate limiting requests",
  provider_unavailable: "the provider returned an error",
  invalid_response: "the provider returned an invalid response",
  network_error: "the provider could not be reached",
  timeout: "the provider did not respond before the timeout",
  missing_key_file: "the vault keyring file is not configured",
  key_file_unreadable: "the vault keyring file could not be read",
  keyring_invalid: "the vault keyring file is invalid",
  unknown_key_version: "the keyring is missing a required key version",
  decryption_failed: "stored credentials could not be decrypted",
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
}

function describeSettingsError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") {
      return "Cannot reach the Chartheart API. Check that the app service and Postgres are running, then retry.";
    }
    return error.message;
  }
  return fallback;
}

function testReasonLabel(reason: string | null): string | null {
  if (reason === null) {
    return null;
  }
  return TEST_REASON_LABELS[reason] ?? reason;
}

function initialDrafts(
  settings: ProviderSettingsResponse,
): Record<string, Record<string, string>> {
  const drafts: Record<string, Record<string, string>> = {};
  for (const provider of settings.providers) {
    const providerDraft: Record<string, string> = {};
    for (const field of provider.credentialFields) {
      providerDraft[field.name] = "";
    }
    for (const field of provider.configFields) {
      providerDraft[field.name] =
        field.name === "base_url" ? (provider.config.baseUrl ?? "") : "";
    }
    drafts[provider.id] = providerDraft;
  }
  return drafts;
}

export interface SettingsPanelProps {
  readonly settings: ProviderSettingsResponse;
  readonly drafts: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly pending: {
    readonly providerId: string;
    readonly action: "save" | "delete" | "test" | "disable" | "enable";
  } | null;
  readonly notice: string | null;
  readonly error: { readonly providerId: string | null; readonly message: string } | null;
  readonly onDraftChange: (providerId: string, fieldName: string, value: string) => void;
  readonly onSave: (provider: ProviderStatus) => void;
  readonly onDelete: (provider: ProviderStatus) => void;
  readonly onTest: (provider: ProviderStatus) => void;
  readonly onToggleDisabled: (provider: ProviderStatus) => void;
}

function VaultBanner({ vault }: { readonly vault: VaultStatus }): ReactElement {
  if (vault.state === "locked") {
    return (
      <div className="vault-banner vault-banner-locked" role="alert">
        <span className="badge badge-down">Locked</span>
        <div>
          <strong>Secret Vault locked</strong>
          <p>
            {vault.message ??
              "Secret Vault is locked because its keyring is unavailable."}{" "}
            Provider credentials cannot be saved, tested or decrypted; existing
            ciphertext is left unchanged. Check the app container&apos;s
            CHARTHEART_VAULT_KEY_FILE secret file.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="vault-banner vault-banner-ready" role="status">
      <span className="badge badge-up">Unlocked</span>
      <div>
        <strong>Secret Vault ready</strong>
        <p>
          Active key version {vault.activeKeyVersion ?? "unknown"}
          {vault.keyVersions.length > 0
            ? ` · available versions ${vault.keyVersions.join(", ")}`
            : ""}
          . Credentials are encrypted with AES-256-GCM and never shown again.
        </p>
      </div>
    </div>
  );
}

function ProviderCard({
  provider,
  vault,
  draft,
  pending,
  onDraftChange,
  onSave,
  onDelete,
  onTest,
  onToggleDisabled,
}: {
  readonly provider: ProviderStatus;
  readonly vault: VaultStatus;
  readonly draft: Readonly<Record<string, string>>;
  readonly pending: SettingsPanelProps["pending"];
  readonly onDraftChange: SettingsPanelProps["onDraftChange"];
  readonly onSave: SettingsPanelProps["onSave"];
  readonly onDelete: SettingsPanelProps["onDelete"];
  readonly onTest: SettingsPanelProps["onTest"];
  readonly onToggleDisabled: SettingsPanelProps["onToggleDisabled"];
}): ReactElement {
  const vaultLocked = vault.state === "locked";
  const providerLocked = provider.state === "locked";
  const providerDisabled = provider.disabled;
  const pendingAction: "save" | "delete" | "test" | "disable" | "enable" | null =
    pending !== null && pending.providerId === provider.id ? pending.action : null;
  const storedFields = new Set(provider.stored.fields);
  const hasStoredCredentials = provider.stored.fields.length > 0;
  const requiredCredentialsPresent = provider.credentialFields
    .filter((field) => field.required)
    .every((field) => storedFields.has(field.name));
  const requiredConfigPresent = provider.configFields
    .filter((field) => field.required)
    .every(() => (provider.config.baseUrl ?? "").length > 0);
  const canTest =
    provider.testable &&
    provider.configured &&
    requiredCredentialsPresent &&
    requiredConfigPresent &&
    !vaultLocked &&
    !providerLocked &&
    !providerDisabled &&
    pending === null;
  const disableMutations = pending !== null || vaultLocked || providerLocked;
  const configOnlyProvider =
    provider.credentialFields.length === 0 &&
    provider.configFields.length > 0;
  const hasConfig = (provider.config.baseUrl ?? "").length > 0;
  const saveLabel =
    provider.credentialFields.length > 0
      ? hasStoredCredentials
        ? "Replace credentials"
        : "Save credentials"
      : hasConfig
        ? "Replace configuration"
        : "Save configuration";
  const hasForm =
    provider.credentialFields.length > 0 || provider.configFields.length > 0;

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onSave(provider);
  };

  const testButton = provider.testable ? (
    <button
      type="button"
      className="btn"
      onClick={() => onTest(provider)}
      disabled={!canTest}
      title={
        canTest
          ? `Test connection for ${provider.name}`
          : providerDisabled
            ? "Provider is disabled in Settings"
            : vaultLocked || providerLocked
              ? "Secret Vault is locked"
              : "Save credentials and configuration before testing"
      }
    >
      {pendingAction === "test" ? "Testing…" : "Test connection"}
    </button>
  ) : null;

  return (
    <article
      className={`card provider-card provider-state-${provider.state}`}
      aria-labelledby={`provider-${provider.id}-title`}
      data-provider={provider.id}
      data-provider-state={provider.state}
      data-provider-disabled={providerDisabled ? "true" : "false"}
      data-auth-mode={provider.authMode}
      data-category={provider.category}
    >
      <header className="provider-head">
        <div>
          <div className="provider-title-row">
            <h2 id={`provider-${provider.id}-title`} className="provider-name">
              {provider.name}
            </h2>
            <span className="badge">
              {CATEGORY_LABELS[provider.category]}
            </span>
            <span className="badge">
              {AUTH_MODE_LABELS[provider.authMode]}
            </span>
          </div>
          <p className="provider-description muted">{provider.description}</p>
        </div>
        <div className="provider-badges">
          {providerDisabled ? (
            <span
              className="badge badge-down"
              data-testid={`provider-${provider.id}-disabled-badge`}
            >
              Disabled
            </span>
          ) : null}
          <span
            className={`badge provider-state-badge state-${provider.state} ${
              provider.state === "configured" || provider.state === "available"
                ? "badge-up"
                : provider.state === "locked" || provider.state === "missing_credentials"
                  ? "badge-down"
                  : "badge-warn"
            }`}
          >
            {STATE_LABELS[provider.state]}
          </span>
        </div>
      </header>

      <div className="provider-body">
        <div className="provider-meta-grid">
          <section aria-label={`${provider.name} stored credentials`}>
            <h3>Stored credentials</h3>
            {hasStoredCredentials ? (
              <p className="small">
                {provider.credentialFields
                  .filter((field) => storedFields.has(field.name))
                  .map((field) => field.label)
                  .join(", ")}
                {" · "}
                key version{provider.stored.keyVersions.length === 1 ? "" : "s"}{" "}
                {provider.stored.keyVersions.join(", ")}
                {provider.stored.updatedAt === null
                  ? ""
                  : ` · updated ${formatTimestamp(provider.stored.updatedAt)}`}
              </p>
            ) : (
              <p className="small muted">No credentials stored.</p>
            )}
            {provider.config.baseUrl === null ? null : (
              <p className="small mono">Base URL: {provider.config.baseUrl}</p>
            )}
            {provider.models.length > 0 ? (
              <p
                className="small"
                data-testid={`provider-${provider.id}-models`}
              >
                Models:{" "}
                <span className="mono">{provider.models.join(", ")}</span>
              </p>
            ) : provider.category === "ai" && provider.configured ? (
              <p
                className="hint"
                data-testid={`provider-${provider.id}-models-empty`}
              >
                Run Test connection to discover available models.
              </p>
            ) : null}
            {provider.lastTest === null ? null : (
              <>
                <p
                  className={`small last-test last-test-${provider.lastTest.outcome}`}
                >
                  Last connection test{" "}
                  {provider.lastTest.outcome === "success" ? "succeeded" : "failed"}
                  {provider.lastTest.reason === null
                    ? ""
                    : `: ${testReasonLabel(provider.lastTest.reason) ?? provider.lastTest.reason}`}{" "}
                  · {formatTimestamp(provider.lastTest.testedAt)}
                </p>
                {provider.lastTest.retryGuidance === null ? null : (
                  <p className="hint last-test-guidance">
                    {provider.lastTest.retryGuidance}
                  </p>
                )}
              </>
            )}
          </section>

          <section aria-label={`${provider.name} capabilities`}>
            <h3>Capabilities</h3>
            <ul className="capability-list">
              {provider.capabilities.map((capability) => {
                const metaParts: string[] = [];
                if (capability.assetClasses.length > 0) {
                  metaParts.push(
                    `Asset classes: ${capability.assetClasses.join(", ")}`,
                  );
                }
                if (capability.delayTier !== null) {
                  metaParts.push(
                    `Delay: ${DELAY_TIER_LABELS[capability.delayTier]}`,
                  );
                }
                if (capability.historyDepth !== null) {
                  metaParts.push(`History: ${capability.historyDepth}`);
                }
                return (
                  <li
                    key={capability.id}
                    data-capability={capability.id}
                    data-capability-state={capability.state}
                  >
                    <div className="capability-row">
                      <span>{capability.label}</span>
                      <span
                        className={`badge ${
                          capability.state === "available"
                            ? "badge-up"
                            : "badge-warn"
                        }`}
                      >
                        {capability.state === "available" ? "Available" : "Gap"}
                      </span>
                    </div>
                    {metaParts.length === 0 ? null : (
                      <p className="hint capability-meta">
                        {metaParts.join(" · ")}
                      </p>
                    )}
                    {capability.note === null ? null : (
                      <p className="hint">{capability.note}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {provider.gaps.length > 0 ? (
          <div className="provider-gaps">
            <h3>Capability gaps</h3>
            <ul>
              {provider.gaps.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {!hasForm ? (
          <>
            <p className="hint provider-public-note">
              No API key or secret is required for this provider.
            </p>
            <div className="provider-actions">
              {testButton}
              <button
                type="button"
                className="btn"
                onClick={() => onToggleDisabled(provider)}
                disabled={pending !== null}
                data-testid={`provider-${provider.id}-toggle-disabled`}
              >
                {pendingAction === "disable"
                  ? "Disabling…"
                  : pendingAction === "enable"
                    ? "Enabling…"
                    : providerDisabled
                      ? "Enable provider"
                      : "Disable provider"}
              </button>
            </div>
          </>
        ) : (
          <form className="provider-form" onSubmit={handleSubmit} noValidate>
            {configOnlyProvider ? (
              <p className="hint provider-public-note">
                No API key or secret is required for this provider. Save the
                local Base URL, then run Test connection to discover models.
              </p>
            ) : null}
            {provider.credentialFields.map((field) => {
              const inputId = `${provider.id}-${field.name}`;
              const hintId = `${inputId}-hint`;
              const value = draft[field.name] ?? "";
              const lockedDisabled = disableMutations || pendingAction !== null;
              return (
                <div className="field" key={field.name}>
                  <label htmlFor={inputId}>{field.label}</label>
                  <input
                    id={inputId}
                    name={field.name}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    onChange={(event) =>
                      onDraftChange(provider.id, field.name, event.target.value)
                    }
                    disabled={lockedDisabled}
                    aria-label={`${provider.name} ${field.label}`}
                    aria-describedby={hintId}
                    placeholder={
                      field.required
                        ? "Enter a new value"
                        : "Enter optional key"
                    }
                    required={field.required}
                  />
                  <p id={hintId} className="hint">
                    {field.description} Stored encrypted; existing values are never
                    displayed.
                  </p>
                </div>
              );
            })}
            {provider.configFields.map((field) => {
              const inputId = `${provider.id}-${field.name}`;
              const hintId = `${inputId}-hint`;
              const value = draft[field.name] ?? provider.config.baseUrl ?? "";
              return (
                <div className="field" key={field.name}>
                  <label htmlFor={inputId}>{field.label}</label>
                  <input
                    id={inputId}
                    name={field.name}
                    type="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    onChange={(event) =>
                      onDraftChange(provider.id, field.name, event.target.value)
                    }
                    disabled={disableMutations || pendingAction !== null}
                    aria-label={`${provider.name} ${field.label}`}
                    aria-describedby={hintId}
                    placeholder={field.placeholder}
                    required={field.required}
                  />
                  <p id={hintId} className="hint">
                    {field.required
                      ? "Required HTTP(S) endpoint base URL (OpenAI-compatible /v1 root); /models is appended for the connection test."
                      : "Optional HTTP(S) endpoint base URL override; leave empty to use the provider default."}
                  </p>
                </div>
              );
            })}
            <div className="provider-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={disableMutations}
              >
                {pendingAction === "save" ? "Saving…" : saveLabel}
              </button>
              {testButton}
              <button
                type="button"
                className="btn"
                onClick={() => onToggleDisabled(provider)}
                disabled={pending !== null}
                data-testid={`provider-${provider.id}-toggle-disabled`}
              >
                {pendingAction === "disable"
                  ? "Disabling…"
                  : pendingAction === "enable"
                    ? "Enabling…"
                    : providerDisabled
                      ? "Enable provider"
                      : "Disable provider"}
              </button>
              {hasStoredCredentials &&
              provider.credentialFields.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => onDelete(provider)}
                  disabled={pending !== null || vaultLocked}
                >
                  {pendingAction === "delete" ? "Deleting…" : "Delete credentials"}
                </button>
              ) : null}
            </div>
          </form>
        )}
      </div>
    </article>
  );
}

export function SettingsPanel({
  settings,
  drafts,
  pending,
  notice,
  error,
  onDraftChange,
  onSave,
  onDelete,
  onTest,
  onToggleDisabled,
}: SettingsPanelProps): ReactElement {
  return (
    <section className="settings-page" aria-labelledby="settings-title">
      <div className="settings-head">
        <div>
          <span className="eyebrow">Settings</span>
          <h1 id="settings-title">Provider settings</h1>
          <p className="muted">
            Configure BYOK market-data and placeholder AI providers. Stored
            credentials are encrypted in the Secret Vault and are never returned
            to the browser; only status and validation metadata are shown.
          </p>
        </div>
      </div>

      <VaultBanner vault={settings.vault} />

      {notice === null ? null : (
        <p className="alert alert-success" role="status">
          {notice}
        </p>
      )}
      {error === null ? null : (
        <p className="alert alert-error" role="alert">
          {error.message}
        </p>
      )}

      <div className="provider-grid">
        {settings.providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            vault={settings.vault}
            draft={drafts[provider.id] ?? {}}
            pending={pending}
            onDraftChange={onDraftChange}
            onSave={onSave}
            onDelete={onDelete}
            onTest={onTest}
            onToggleDisabled={onToggleDisabled}
          />
        ))}
      </div>
    </section>
  );
}

type SettingsState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly settings: ProviderSettingsResponse };

export function SettingsPage({
  csrfToken,
  onRefreshSession,
}: {
  readonly csrfToken: string;
  readonly onRefreshSession: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<SettingsState>({ kind: "loading" });
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>(
    {},
  );
  const [pending, setPending] = useState<
    | {
        readonly providerId: string;
        readonly action: "save" | "delete" | "test" | "disable" | "enable";
      }
    | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<{
    readonly providerId: string | null;
    readonly message: string;
  } | null>(null);

  const handleLoadError = useCallback(
    async (loadError: unknown): Promise<void> => {
      if (loadError instanceof ApiError && loadError.code === "unauthenticated") {
        await onRefreshSession();
        return;
      }
      setState({
        kind: "error",
        message: describeSettingsError(
          loadError,
          "Could not load provider settings. Check that the Chartheart API and Postgres are running, then retry.",
        ),
      });
    },
    [onRefreshSession],
  );

  const loadSettings = useCallback(async (): Promise<void> => {
    setState({ kind: "loading" });
    try {
      const settings = await fetchProviderSettings();
      setState({ kind: "ready", settings });
      setDrafts(initialDrafts(settings));
    } catch (loadError) {
      await handleLoadError(loadError);
    }
  }, [handleLoadError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const settings = await fetchProviderSettings();
        if (!cancelled) {
          setState({ kind: "ready", settings });
          setDrafts(initialDrafts(settings));
        }
      } catch (loadError) {
        if (cancelled) {
          return;
        }
        await handleLoadError(loadError);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handleLoadError]);

  const refreshAfterLock = useCallback(async (): Promise<void> => {
    try {
      const settings = await fetchProviderSettings();
      setState({ kind: "ready", settings });
    } catch {
      // The original vault-locked error remains visible.
    }
  }, []);

  const handleDraftChange = useCallback(
    (providerId: string, fieldName: string, value: string): void => {
      setDrafts((current) => ({
        ...current,
        [providerId]: {
          ...(current[providerId] ?? {}),
          [fieldName]: value,
        },
      }));
    },
    [],
  );

  const applyProviderUpdate = useCallback(
    (
      vault: VaultStatus,
      provider: ProviderStatus,
      clearCredentialFields: boolean,
    ): void => {
      setState((current) => {
        if (current.kind !== "ready") {
          return current;
        }
        return {
          kind: "ready",
          settings: {
            vault,
            providers: current.settings.providers.map((entry) =>
              entry.id === provider.id ? provider : entry,
            ),
          },
        };
      });
      setDrafts((current) => {
        const nextProvider: Record<string, string> = {
          ...(current[provider.id] ?? {}),
        };
        for (const field of provider.credentialFields) {
          if (clearCredentialFields) {
            nextProvider[field.name] = "";
          } else if (nextProvider[field.name] === undefined) {
            nextProvider[field.name] = "";
          }
        }
        for (const field of provider.configFields) {
          if (field.name === "base_url") {
            nextProvider[field.name] = provider.config.baseUrl ?? "";
          }
        }
        return { ...current, [provider.id]: nextProvider };
      });
    },
    [],
  );

  const handleSave = useCallback(
    async (provider: ProviderStatus): Promise<void> => {
      if (pending !== null) {
        return;
      }
      const providerDraft = drafts[provider.id] ?? {};
      const credentials: Record<string, string> = {};
      for (const field of provider.credentialFields) {
        const value = providerDraft[field.name] ?? "";
        if (value.trim().length === 0) {
          if (!field.required) {
            continue;
          }
          setError({
            providerId: provider.id,
            message: `Enter ${field.label} before saving ${provider.name} credentials.`,
          });
          if (typeof document !== "undefined") {
            document
              .getElementById(`${provider.id}-${field.name}`)
              ?.focus();
          }
          return;
        }
        credentials[field.name] = value;
      }
      const savingCredentials =
        provider.credentialFields.length > 0 &&
        Object.keys(credentials).length > 0;
      if (
        provider.credentialFields.length > 0 &&
        !savingCredentials &&
        provider.configFields.length === 0
      ) {
        setError({
          providerId: provider.id,
          message: `Enter ${provider.credentialFields[0]?.label ?? "a credential"} before saving ${provider.name} credentials.`,
        });
        if (typeof document !== "undefined" && provider.credentialFields[0] !== undefined) {
          document
            .getElementById(`${provider.id}-${provider.credentialFields[0].name}`)
            ?.focus();
        }
        return;
      }
      let config: Record<string, string> | undefined;
      if (provider.configFields.length > 0) {
        const nextConfig: Record<string, string> = {};
        for (const field of provider.configFields) {
          const value = (providerDraft[field.name] ?? "").trim();
          if (field.required && value.length === 0) {
            setError({
              providerId: provider.id,
              message: `Enter a ${field.label} before saving ${provider.name}.`,
            });
            if (typeof document !== "undefined") {
              document
                .getElementById(`${provider.id}-${field.name}`)
                ?.focus();
            }
            return;
          }
          if (value.length > 0) {
            nextConfig[field.name] = value;
          }
        }
        if (Object.keys(nextConfig).length > 0) {
          config = nextConfig;
        }
      }
      if (!savingCredentials && config === undefined) {
        setError({
          providerId: provider.id,
          message: `Enter a ${provider.credentialFields[0]?.label ?? provider.configFields[0]?.label ?? "credential or configuration value"} before saving ${provider.name}.`,
        });
        return;
      }

      setPending({ providerId: provider.id, action: "save" });
      setNotice(null);
      setError(null);
      try {
        const response = await saveProviderCredentials(
          provider.id,
          csrfToken,
          {
            ...(savingCredentials ? { credentials } : {}),
            ...(config === undefined ? {} : { config }),
          },
        );
        applyProviderUpdate(response.vault, response.provider, true);
        const replacement =
          response.result.outcome === "replaced" ? "replaced" : "saved";
        setNotice(
          savingCredentials
            ? `${provider.name} credentials ${replacement}.`
            : `${provider.name} configuration ${replacement}.`,
        );
      } catch (saveError) {
        if (saveError instanceof ApiError && saveError.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        setError({
          providerId: provider.id,
          message: describeSettingsError(
            saveError,
            `Could not save ${provider.name} credentials.`,
          ),
        });
        if (saveError instanceof ApiError && saveError.code === "vault_locked") {
          await refreshAfterLock();
        }
      } finally {
        setPending(null);
      }
    },
    [
      applyProviderUpdate,
      csrfToken,
      drafts,
      onRefreshSession,
      pending,
      refreshAfterLock,
    ],
  );

  const handleDelete = useCallback(
    async (provider: ProviderStatus): Promise<void> => {
      if (pending !== null) {
        return;
      }
      setPending({ providerId: provider.id, action: "delete" });
      setNotice(null);
      setError(null);
      try {
        const response = await deleteProviderCredentials(provider.id, csrfToken);
        applyProviderUpdate(response.vault, response.provider, true);
        setNotice(`${provider.name} credentials deleted.`);
      } catch (deleteError) {
        if (
          deleteError instanceof ApiError &&
          deleteError.code === "unauthenticated"
        ) {
          await onRefreshSession();
          return;
        }
        setError({
          providerId: provider.id,
          message: describeSettingsError(
            deleteError,
            `Could not delete ${provider.name} credentials.`,
          ),
        });
        if (
          deleteError instanceof ApiError &&
          deleteError.code === "vault_locked"
        ) {
          await refreshAfterLock();
        }
      } finally {
        setPending(null);
      }
    },
    [applyProviderUpdate, csrfToken, onRefreshSession, pending, refreshAfterLock],
  );

  const handleToggleDisabled = useCallback(
    async (provider: ProviderStatus): Promise<void> => {
      if (pending !== null) {
        return;
      }
      const nextDisabled = !provider.disabled;
      setPending({
        providerId: provider.id,
        action: nextDisabled ? "disable" : "enable",
      });
      setNotice(null);
      setError(null);
      try {
        const response = await updateProviderControl(
          provider.id,
          nextDisabled,
          csrfToken,
        );
        setState((current) => {
          if (current.kind !== "ready") {
            return current;
          }
          return {
            kind: "ready",
            settings: {
              vault: current.settings.vault,
              providers: current.settings.providers.map((entry) =>
                entry.id === response.provider.id ? response.provider : entry,
              ),
            },
          };
        });
        setNotice(
          nextDisabled
            ? `${provider.name} disabled. Stored credentials are retained.`
            : `${provider.name} enabled.`,
        );
      } catch (toggleError) {
        if (
          toggleError instanceof ApiError &&
          toggleError.code === "unauthenticated"
        ) {
          await onRefreshSession();
          return;
        }
        setError({
          providerId: provider.id,
          message: describeSettingsError(
            toggleError,
            `Could not ${nextDisabled ? "disable" : "enable"} ${provider.name}.`,
          ),
        });
      } finally {
        setPending(null);
      }
    },
    [csrfToken, onRefreshSession, pending],
  );

  const handleTest = useCallback(
    async (provider: ProviderStatus): Promise<void> => {
      if (pending !== null) {
        return;
      }
      setPending({ providerId: provider.id, action: "test" });
      setNotice(null);
      setError(null);
      try {
        const response = await testProviderConnection(provider.id, csrfToken);
        applyProviderUpdate(response.vault, response.provider, false);
        if (response.result.outcome === "success") {
          setNotice(`${provider.name} connection test succeeded.`);
        } else {
          setError({
            providerId: provider.id,
            message: `${provider.name} connection test failed: ${response.result.message}${
              response.result.retryGuidance === null
                ? ""
                : ` ${response.result.retryGuidance}`
            }`,
          });
        }
      } catch (testError) {
        if (testError instanceof ApiError && testError.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        setError({
          providerId: provider.id,
          message: describeSettingsError(
            testError,
            `Could not test the ${provider.name} connection.`,
          ),
        });
        if (testError instanceof ApiError && testError.code === "vault_locked") {
          await refreshAfterLock();
        }
      } finally {
        setPending(null);
      }
    },
    [applyProviderUpdate, csrfToken, onRefreshSession, pending, refreshAfterLock],
  );

  if (state.kind === "loading") {
    return (
      <section className="settings-page" aria-labelledby="settings-title">
        <div className="settings-head">
          <div>
            <span className="eyebrow">Settings</span>
            <h1 id="settings-title">Provider settings</h1>
          </div>
        </div>
        <div className="state-block" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <p>Loading provider settings…</p>
        </div>
      </section>
    );
  }

  if (state.kind === "error") {
    return (
      <section className="settings-page" aria-labelledby="settings-title">
        <div className="settings-head">
          <div>
            <span className="eyebrow">Settings</span>
            <h1 id="settings-title">Provider settings</h1>
          </div>
        </div>
        <div className="card home-card">
          <div className="home-body">
            <p className="alert alert-error" role="alert">
              {state.message}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void loadSettings()}
            >
              Retry provider settings
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <SettingsPanel
      settings={state.settings}
      drafts={drafts}
      pending={pending}
      notice={notice}
      error={error}
      onDraftChange={handleDraftChange}
      onSave={(provider) => void handleSave(provider)}
      onDelete={(provider) => void handleDelete(provider)}
      onTest={(provider) => void handleTest(provider)}
      onToggleDisabled={(provider) => void handleToggleDisabled(provider)}
    />
  );
}
