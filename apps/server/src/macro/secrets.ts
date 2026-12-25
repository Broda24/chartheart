import {
  VaultLockedError,
  loadVaultKeyring,
  openSecret,
} from "@chartheart/shared";
import type { SecretVaultStore } from "@chartheart/db";
import {
  DEFAULT_MACRO_SECRETS,
  type MacroSecretResolution,
} from "./types.js";

export interface VaultMacroSecretLoaderOptions {
  readonly vaultStore: SecretVaultStore;
  readonly vaultKeyFile?: string;
  readonly readKeyFile?: (path: string) => string;
}

type ProviderKeyResult =
  | { readonly apiKey: string }
  | { readonly apiKey: null; readonly reason: "unconfigured" | "vault_locked" | "decryption_failed" };

async function resolveProviderKey(
  provider: "bls" | "bea",
  options: VaultMacroSecretLoaderOptions,
): Promise<ProviderKeyResult> {
  let rows;
  try {
    rows = await options.vaultStore.getProviderSecrets(provider);
  } catch {
    return { apiKey: null, reason: "decryption_failed" };
  }
  const row = rows.find((entry) => entry.secretType === "api_key");
  if (row === undefined) {
    return { apiKey: null, reason: "unconfigured" };
  }
  try {
    const keyring =
      options.readKeyFile === undefined
        ? loadVaultKeyring(options.vaultKeyFile)
        : loadVaultKeyring(options.vaultKeyFile, options.readKeyFile);
    const plaintext = openSecret({
      keyring,
      provider,
      secretType: row.secretType,
      keyVersion: row.keyVersion,
      nonce: row.nonce,
      ciphertext: row.ciphertext,
      authTag: row.authTag,
    });
    return { apiKey: plaintext };
  } catch (error) {
    if (error instanceof VaultLockedError) {
      return { apiKey: null, reason: "vault_locked" };
    }
    return { apiKey: null, reason: "decryption_failed" };
  }
}

/**
 * Decrypts optional BLS/BEA keys in-process for macro ingestion. Plaintext keys
 * stay only in memory for the outgoing request; gap notes never include them.
 */
export function createVaultMacroSecretLoader(
  options: VaultMacroSecretLoaderOptions,
): () => Promise<MacroSecretResolution> {
  return async (): Promise<MacroSecretResolution> => {
    const [bls, bea] = await Promise.all([
      resolveProviderKey("bls", options),
      resolveProviderKey("bea", options),
    ]);
    const blsNote =
      bls.apiKey !== null
        ? null
        : bls.reason === "vault_locked"
          ? "Secret Vault is locked; BLS optional API key could not be loaded and keyless public API v1 access is used."
          : bls.reason === "decryption_failed"
            ? "Stored BLS optional API key could not be decrypted; keyless public API v1 access is used."
            : DEFAULT_MACRO_SECRETS.bls.note;
    const beaNote =
      bea.apiKey !== null
        ? null
        : bea.reason === "vault_locked"
          ? "Secret Vault is locked; BEA API UserID could not be loaded and BEA national accounts are unavailable."
          : bea.reason === "decryption_failed"
            ? "Stored BEA API UserID could not be decrypted; BEA national accounts are unavailable."
            : DEFAULT_MACRO_SECRETS.bea.note;
    return {
      bls: { apiKey: bls.apiKey, note: blsNote },
      bea: { apiKey: bea.apiKey, note: beaNote },
    };
  };
}
