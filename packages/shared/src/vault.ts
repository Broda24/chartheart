import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

export const VAULT_CIPHER_ALGORITHM = "aes-256-gcm" as const;
export const VAULT_KEY_BYTES = 32;
export const VAULT_NONCE_BYTES = 12;
export const VAULT_AUTH_TAG_BYTES = 16;
export const VAULT_KEYRING_MAX_BYTES = 64 * 1024;
export const VAULT_KEYRING_MAX_KEYS = 64;

export const VAULT_LOCK_REASONS = [
  "missing_key_file",
  "key_file_unreadable",
  "keyring_invalid",
  "unknown_key_version",
  "decryption_failed",
] as const;

export type VaultLockReason = (typeof VAULT_LOCK_REASONS)[number];

const VAULT_LOCK_MESSAGES: Record<VaultLockReason, string> = {
  missing_key_file:
    "the vault keyring file is not configured (set CHARTHEART_VAULT_KEY_FILE)",
  key_file_unreadable: "the vault keyring file could not be read",
  keyring_invalid: "the vault keyring file is invalid",
  unknown_key_version:
    "the keyring does not contain the required key version",
  decryption_failed:
    "stored credentials could not be decrypted with the current keyring",
};

export function vaultLockDetail(reason: VaultLockReason): string {
  return VAULT_LOCK_MESSAGES[reason];
}

export function vaultLockedMessage(reason: VaultLockReason): string {
  return `Secret Vault is locked: ${VAULT_LOCK_MESSAGES[reason]}.`;
}

export class VaultLockedError extends Error {
  readonly reason: VaultLockReason;

  constructor(reason: VaultLockReason) {
    super(vaultLockedMessage(reason));
    this.name = "VaultLockedError";
    this.reason = reason;
  }
}

const keyringDocumentSchema = z
  .object({
    activeVersion: z.number().int().positive().max(2_147_483_647),
    keys: z.record(
      z.string().regex(/^[1-9][0-9]*$/),
      z.string().min(1).max(1_024),
    ),
  })
  .strict();

function decodeVaultKey(encoded: string): Buffer | null {
  const trimmed = encoded.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    return null;
  }
  const bytes = Buffer.from(trimmed, "base64");
  if (
    bytes.length !== VAULT_KEY_BYTES ||
    bytes.toString("base64") !== trimmed
  ) {
    return null;
  }
  return bytes;
}

/**
 * In-memory vault keyring. Key bytes are held in a private field and are never
 * included in JSON serialization, logs or error messages.
 */
export class VaultKeyring {
  readonly activeVersion: number;
  readonly #keys: ReadonlyMap<number, Buffer>;

  private constructor(
    activeVersion: number,
    keys: ReadonlyMap<number, Buffer>,
  ) {
    this.activeVersion = activeVersion;
    this.#keys = keys;
  }

  static parse(raw: string): VaultKeyring {
    if (raw.length === 0 || raw.length > VAULT_KEYRING_MAX_BYTES) {
      throw new VaultLockedError("keyring_invalid");
    }
    let document: unknown;
    try {
      document = JSON.parse(raw) as unknown;
    } catch {
      throw new VaultLockedError("keyring_invalid");
    }
    const parsed = keyringDocumentSchema.safeParse(document);
    if (!parsed.success) {
      throw new VaultLockedError("keyring_invalid");
    }
    const entries = Object.entries(parsed.data.keys);
    if (entries.length === 0 || entries.length > VAULT_KEYRING_MAX_KEYS) {
      throw new VaultLockedError("keyring_invalid");
    }
    const keys = new Map<number, Buffer>();
    for (const [rawVersion, encoded] of entries) {
      const version = Number(rawVersion);
      if (
        !Number.isSafeInteger(version) ||
        version <= 0 ||
        version > 2_147_483_647 ||
        String(version) !== rawVersion
      ) {
        throw new VaultLockedError("keyring_invalid");
      }
      const key = decodeVaultKey(encoded);
      if (key === null) {
        throw new VaultLockedError("keyring_invalid");
      }
      keys.set(version, key);
    }
    if (!keys.has(parsed.data.activeVersion)) {
      throw new VaultLockedError("keyring_invalid");
    }
    return new VaultKeyring(parsed.data.activeVersion, keys);
  }

  static generate(activeVersion: number, versions?: readonly number[]): VaultKeyring {
    const chosen = versions ?? [activeVersion];
    const keys = new Map<number, Buffer>();
    for (const version of chosen) {
      keys.set(version, randomBytes(VAULT_KEY_BYTES));
    }
    if (!keys.has(activeVersion)) {
      keys.set(activeVersion, randomBytes(VAULT_KEY_BYTES));
    }
    return new VaultKeyring(activeVersion, keys);
  }

  static fromKeys(
    activeVersion: number,
    entries: ReadonlyMap<number, Buffer>,
  ): VaultKeyring {
    const keys = new Map<number, Buffer>();
    for (const [version, key] of entries) {
      if (key.length !== VAULT_KEY_BYTES) {
        throw new VaultLockedError("keyring_invalid");
      }
      keys.set(version, Buffer.from(key));
    }
    if (!keys.has(activeVersion)) {
      throw new VaultLockedError("keyring_invalid");
    }
    return new VaultKeyring(activeVersion, keys);
  }

  hasKeyVersion(version: number): boolean {
    return this.#keys.has(version);
  }

  keyVersions(): readonly number[] {
    return [...this.#keys.keys()].sort((left, right) => left - right);
  }

  /** Internal helper for AES-GCM sealing/opening. Never serialize the result. */
  keyForVersion(version: number): Buffer {
    const key = this.#keys.get(version);
    if (key === undefined) {
      throw new VaultLockedError("unknown_key_version");
    }
    return key;
  }

  toJSON(): { readonly activeVersion: number; readonly keyVersions: readonly number[] } {
    return {
      activeVersion: this.activeVersion,
      keyVersions: this.keyVersions(),
    };
  }
}

export type VaultKeyFileReader = (path: string) => string;

export function readVaultKeyFile(path: string, readFile: VaultKeyFileReader): string {
  try {
    return readFile(path);
  } catch {
    throw new VaultLockedError("key_file_unreadable");
  }
}

export function loadVaultKeyring(
  path: string | undefined,
  readFile: VaultKeyFileReader = (filePath) => readFileSync(filePath, "utf8"),
): VaultKeyring {
  if (path === undefined || path.trim().length === 0) {
    throw new VaultLockedError("missing_key_file");
  }
  const raw = readVaultKeyFile(path, readFile);
  return VaultKeyring.parse(raw);
}

export interface VaultAadBinding {
  readonly provider: string;
  readonly secretType: string;
  readonly keyVersion: number;
}

export function buildVaultAad(binding: VaultAadBinding): Buffer {
  return Buffer.from(
    JSON.stringify([
      "chartheart:vault:aes-256-gcm:v1",
      binding.provider,
      binding.secretType,
      binding.keyVersion,
    ]),
    "utf8",
  );
}

export interface SealSecretInput {
  readonly keyring: VaultKeyring;
  readonly provider: string;
  readonly secretType: string;
  readonly plaintext: string;
  readonly keyVersion?: number;
}

export interface SealedSecret {
  readonly keyVersion: number;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly authTag: Buffer;
}

export function sealSecret(input: SealSecretInput): SealedSecret {
  const keyVersion = input.keyVersion ?? input.keyring.activeVersion;
  const key = input.keyring.keyForVersion(keyVersion);
  const nonce = randomBytes(VAULT_NONCE_BYTES);
  const aad = buildVaultAad({
    provider: input.provider,
    secretType: input.secretType,
    keyVersion,
  });
  const cipher = createCipheriv(VAULT_CIPHER_ALGORITHM, key, nonce, {
    authTagLength: VAULT_AUTH_TAG_BYTES,
  });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    cipher.update(input.plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return { keyVersion, nonce, ciphertext, authTag };
}

export interface OpenSecretInput extends VaultAadBinding {
  readonly keyring: VaultKeyring;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly authTag: Buffer;
}

export function openSecret(input: OpenSecretInput): string {
  if (!input.keyring.hasKeyVersion(input.keyVersion)) {
    throw new VaultLockedError("unknown_key_version");
  }
  const key = input.keyring.keyForVersion(input.keyVersion);
  if (
    input.nonce.length !== VAULT_NONCE_BYTES ||
    input.authTag.length !== VAULT_AUTH_TAG_BYTES ||
    input.ciphertext.length === 0
  ) {
    throw new VaultLockedError("decryption_failed");
  }
  const aad = buildVaultAad({
    provider: input.provider,
    secretType: input.secretType,
    keyVersion: input.keyVersion,
  });
  try {
    const decipher = createDecipheriv(VAULT_CIPHER_ALGORITHM, key, input.nonce, {
      authTagLength: VAULT_AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(input.authTag);
    const plaintext = Buffer.concat([
      decipher.update(input.ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    throw new VaultLockedError("decryption_failed");
  }
}
