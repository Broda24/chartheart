import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  VAULT_AUTH_TAG_BYTES,
  VAULT_KEY_BYTES,
  VAULT_NONCE_BYTES,
  VaultKeyring,
  VaultLockedError,
  buildVaultAad,
  loadVaultKeyring,
  openSecret,
  readVaultKeyFile,
  sealSecret,
} from "@chartheart/shared";

function encodeKeyring(document: {
  readonly activeVersion: number;
  readonly keys: Readonly<Record<string, string>>;
}): string {
  return JSON.stringify(document);
}

function makeKeyring(
  activeVersion = 2,
  keyVersions: readonly number[] = [1, 2],
): { rendered: string; keyBytes: Record<string, string>; keyring: VaultKeyring } {
  const keys: Record<string, string> = {};
  for (const version of keyVersions) {
    const bytes = randomBytes(VAULT_KEY_BYTES);
    keys[String(version)] = bytes.toString("base64");
  }
  const rendered = encodeKeyring({ activeVersion, keys });
  return {
    rendered,
    keyBytes: keys,
    keyring: VaultKeyring.parse(rendered),
  };
}

describe("vault keyring parsing and file loading", () => {
  it("parses versioned 32-byte base64 keys and does not serialize key material", () => {
    const { keyring, keyBytes } = makeKeyring(2, [1, 2]);

    expect(keyring.activeVersion).toBe(2);
    expect(keyring.keyVersions()).toEqual([1, 2]);
    expect(keyring.hasKeyVersion(1)).toBe(true);
    expect(keyring.hasKeyVersion(3)).toBe(false);
    expect(JSON.parse(JSON.stringify(keyring))).toEqual({
      activeVersion: 2,
      keyVersions: [1, 2],
    });
    expect(keyring.toJSON()).not.toHaveProperty("keys");
    expect(Object.keys(keyring.toJSON())).toEqual(["activeVersion", "keyVersions"]);
    for (const encoded of Object.values(keyBytes)) {
      expect(JSON.stringify(keyring)).not.toContain(encoded);
    }
    expect(keyring.keyForVersion(1).length).toBe(VAULT_KEY_BYTES);
    expect(() => keyring.keyForVersion(9)).toThrow(VaultLockedError);
  });

  it.each([
    ["not json", "not-json"],
    ["empty string", ""],
    ["extra top-level field", encodeKeyring({ activeVersion: 1, keys: { "1": randomBytes(32).toString("base64") }, extra: true } as never)],
    ["missing active key", encodeKeyring({ activeVersion: 2, keys: { "1": randomBytes(32).toString("base64") } })],
    ["zero active version", encodeKeyring({ activeVersion: 0, keys: { "0": randomBytes(32).toString("base64") } })],
    ["non canonical version label", encodeKeyring({ activeVersion: 1, keys: { "01": randomBytes(32).toString("base64") } })],
    ["short key", encodeKeyring({ activeVersion: 1, keys: { "1": randomBytes(16).toString("base64") } })],
    ["invalid base64", encodeKeyring({ activeVersion: 1, keys: { "1": "not-base64" } })],
    ["non canonical base64", encodeKeyring({ activeVersion: 1, keys: { "1": randomBytes(32).toString("base64url") } })],
    ["empty key map", encodeKeyring({ activeVersion: 1, keys: {} })],
  ])("rejects %s as a locked invalid keyring", (_label, raw) => {
    expect(() => VaultKeyring.parse(raw)).toThrow(VaultLockedError);
    try {
      VaultKeyring.parse(raw);
    } catch (error) {
      expect(error).toBeInstanceOf(VaultLockedError);
      expect((error as VaultLockedError).reason).toBe("keyring_invalid");
      if (raw.length > 0) {
        expect((error as Error).message).not.toContain(raw);
      }
    }
  });

  it("fails closed for missing, unreadable and invalid key files", () => {
    expect(() => loadVaultKeyring(undefined)).toThrow(/not configured/);
    try {
      loadVaultKeyring(undefined);
    } catch (error) {
      expect((error as VaultLockedError).reason).toBe("missing_key_file");
    }

    expect(() => readVaultKeyFile("/run/secrets/vault", () => {
      throw new Error("synthetic read failure");
    })).toThrow(/could not be read/);
    try {
      loadVaultKeyring("/run/secrets/vault", () => {
        throw new Error("synthetic read failure");
      });
    } catch (error) {
      expect((error as VaultLockedError).reason).toBe("key_file_unreadable");
    }

    let readPath = "";
    const loaded = loadVaultKeyring("/run/secrets/vault", (path) => {
      readPath = path;
      return makeKeyring(1, [1]).rendered;
    });
    expect(readPath).toBe("/run/secrets/vault");
    expect(loaded.activeVersion).toBe(1);
  });
});

describe("AES-256-GCM secret sealing", () => {
  it("uses a random 96-bit nonce per write, stores no plaintext and round-trips", () => {
    const { keyring } = makeKeyring(1, [1]);
    const plaintext = ["synthetic", "vault", "plaintext", "value"].join("-");
    const provider = "alpaca";
    const secretType = "api_key";

    const first = sealSecret({ keyring, provider, secretType, plaintext });
    const second = sealSecret({ keyring, provider, secretType, plaintext });

    expect(first.keyVersion).toBe(1);
    expect(first.nonce.length).toBe(VAULT_NONCE_BYTES);
    expect(first.authTag.length).toBe(VAULT_AUTH_TAG_BYTES);
    expect(second.nonce.length).toBe(VAULT_NONCE_BYTES);
    expect(Buffer.compare(first.nonce, second.nonce)).not.toBe(0);
    expect(Buffer.compare(first.ciphertext, second.ciphertext)).not.toBe(0);
    for (const buffer of [first.ciphertext, first.authTag, first.nonce]) {
      expect(buffer.toString("utf8")).not.toContain(plaintext);
      expect(buffer.toString("base64")).not.toContain(Buffer.from(plaintext).toString("base64"));
    }

    expect(
      openSecret({
        keyring,
        provider,
        secretType,
        keyVersion: first.keyVersion,
        nonce: first.nonce,
        ciphertext: first.ciphertext,
        authTag: first.authTag,
      }),
    ).toBe(plaintext);
    expect(
      openSecret({
        keyring,
        provider,
        secretType,
        keyVersion: second.keyVersion,
        nonce: second.nonce,
        ciphertext: second.ciphertext,
        authTag: second.authTag,
      }),
    ).toBe(plaintext);
  });

  it("binds AAD to provider, secret type and key version", () => {
    const { keyring } = makeKeyring(2, [1, 2]);
    const sealed = sealSecret({
      keyring,
      provider: "alpaca",
      secretType: "api_key",
      plaintext: "synthetic-bound-secret",
      keyVersion: 1,
    });

    const base = {
      keyring,
      provider: "alpaca",
      secretType: "api_key",
      keyVersion: 1,
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
      authTag: sealed.authTag,
    };
    expect(openSecret(base)).toBe("synthetic-bound-secret");

    const mismatches = [
      { ...base, provider: "deepseek" },
      { ...base, secretType: "api_secret" },
      { ...base, keyVersion: 2 },
    ];
    for (const mismatch of mismatches) {
      expect(() => openSecret(mismatch)).toThrow(VaultLockedError);
      try {
        openSecret(mismatch);
      } catch (error) {
        expect((error as VaultLockedError).reason).toBe("decryption_failed");
        expect((error as Error).message).not.toContain("synthetic-bound-secret");
      }
    }

    expect(buildVaultAad({ provider: "alpaca", secretType: "api_key", keyVersion: 1 }).toString())
      .not.toBe(
        buildVaultAad({ provider: "alpaca", secretType: "api_key", keyVersion: 2 }).toString(),
      );
  });

  it("fails closed for unknown key versions, wrong keys and tampered ciphertext or tag", () => {
    const oldRing = makeKeyring(1, [1]);
    const wrongRing = makeKeyring(1, [1]);
    const sealed = sealSecret({
      keyring: oldRing.keyring,
      provider: "deepseek",
      secretType: "api_key",
      plaintext: "synthetic-tamper-secret",
    });
    const base = {
      provider: "deepseek",
      secretType: "api_key",
      keyVersion: 1,
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
      authTag: sealed.authTag,
    };

    try {
      openSecret({
        ...base,
        keyring: VaultKeyring.parse(
          encodeKeyring({
            activeVersion: 2,
            keys: { "2": randomBytes(32).toString("base64") },
          }),
        ),
      });
      throw new Error("expected unknown key version failure");
    } catch (error) {
      expect(error).toBeInstanceOf(VaultLockedError);
      expect((error as VaultLockedError).reason).toBe("unknown_key_version");
    }

    const wrongKeyCases = [
      () => openSecret({ ...base, keyring: wrongRing.keyring }),
      () => openSecret({ ...base, keyring: oldRing.keyring, ciphertext: Buffer.from(sealed.ciphertext).fill(0) }),
      () => openSecret({ ...base, keyring: oldRing.keyring, authTag: Buffer.alloc(16) }),
      () => openSecret({ ...base, keyring: oldRing.keyring, nonce: Buffer.alloc(12) }),
      () => openSecret({ ...base, keyring: oldRing.keyring, authTag: Buffer.alloc(8) }),
    ];
    for (const operation of wrongKeyCases) {
      expect(operation).toThrow(VaultLockedError);
      try {
        operation();
      } catch (error) {
        expect((error as VaultLockedError).reason).toBe("decryption_failed");
        expect((error as Error).message).not.toContain("synthetic-tamper-secret");
      }
    }
  });

  it("decrypts rows sealed with an old key version while sealing new writes with the active version", () => {
    const { keyring } = makeKeyring(2, [1, 2]);
    const oldSealed = sealSecret({
      keyring,
      provider: "alpaca",
      secretType: "api_secret",
      plaintext: "synthetic-old-version-secret",
      keyVersion: 1,
    });
    const newSealed = sealSecret({
      keyring,
      provider: "alpaca",
      secretType: "api_secret",
      plaintext: "synthetic-new-version-secret",
    });

    expect(oldSealed.keyVersion).toBe(1);
    expect(newSealed.keyVersion).toBe(2);
    expect(
      openSecret({
        keyring,
        provider: "alpaca",
        secretType: "api_secret",
        keyVersion: 1,
        nonce: oldSealed.nonce,
        ciphertext: oldSealed.ciphertext,
        authTag: oldSealed.authTag,
      }),
    ).toBe("synthetic-old-version-secret");
    expect(
      openSecret({
        keyring,
        provider: "alpaca",
        secretType: "api_secret",
        keyVersion: 2,
        nonce: newSealed.nonce,
        ciphertext: newSealed.ciphertext,
        authTag: newSealed.authTag,
      }),
    ).toBe("synthetic-new-version-secret");
  });
});
