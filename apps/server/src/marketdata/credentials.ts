import type { SecretVaultStore } from "@chartheart/db";
import {
  VaultLockedError,
  loadVaultKeyring,
  openSecret,
  type VaultKeyring,
} from "@chartheart/shared";
import { MarketProviderError } from "./errors.js";

export interface AlpacaCredentials {
  readonly apiKey: string;
  readonly apiSecret: string;
}

export interface AlpacaCredentialOptions {
  readonly vaultStore: SecretVaultStore;
  readonly vaultKeyFile?: string;
  readonly readKeyFile?: (path: string) => string;
}

function inspectKeyring(options: AlpacaCredentialOptions): VaultKeyring {
  try {
    return options.readKeyFile === undefined
      ? loadVaultKeyring(options.vaultKeyFile)
      : loadVaultKeyring(options.vaultKeyFile, options.readKeyFile);
  } catch (error) {
    if (error instanceof VaultLockedError) {
      throw new MarketProviderError({
        code: "vault_locked",
        reason: error.reason,
        message:
          "Alpaca market data is unavailable because the Secret Vault is locked.",
        retryable: false,
      });
    }
    throw error;
  }
}

/**
 * Decrypts Alpaca BYOK credentials inside the server process only. Secrets are
 * returned to the outgoing request builder and never logged or serialized.
 */
export async function readAlpacaCredentials(
  options: AlpacaCredentialOptions,
): Promise<AlpacaCredentials> {
  const keyring = inspectKeyring(options);
  const rows = await options.vaultStore.getProviderSecrets("alpaca");
  const byType = new Map(rows.map((row) => [row.secretType, row]));
  const apiKeyRow = byType.get("api_key");
  const apiSecretRow = byType.get("api_secret");
  if (apiKeyRow === undefined || apiSecretRow === undefined) {
    throw new MarketProviderError({
      code: "missing_credentials",
      reason: "not_configured",
      message:
        "Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities.",
      retryable: false,
    });
  }
  const open = (row: typeof apiKeyRow): string => {
    try {
      return openSecret({
        keyring,
        provider: row.provider,
        secretType: row.secretType,
        keyVersion: row.keyVersion,
        nonce: row.nonce,
        ciphertext: row.ciphertext,
        authTag: row.authTag,
      });
    } catch (error) {
      if (error instanceof VaultLockedError) {
        throw new MarketProviderError({
          code: "vault_locked",
          reason: error.reason,
          message:
            "Alpaca credentials could not be decrypted because the Secret Vault is locked.",
          retryable: false,
        });
      }
      throw error;
    }
  };
  const apiKey = open(apiKeyRow);
  const apiSecret = open(apiSecretRow);
  if (apiKey.length === 0 || apiSecret.length === 0) {
    throw new MarketProviderError({
      code: "missing_credentials",
      reason: "not_configured",
      message:
        "Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities.",
      retryable: false,
    });
  }
  return { apiKey, apiSecret };
}
