import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOGIN_THROTTLE,
  DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  adminEmailSchema,
  adminLoginRequestSchema,
  adminSetupRequestSchema,
  constantTimeEqual,
  generateCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  loginBackoffDelayMs,
  parsePublicOrigin,
  passwordValidationError,
  verifyPassword,
  verifySetupToken,
} from "@chartheart/shared";

describe("password validation and Argon2id hashing", () => {
  it("requires at least 12 characters", () => {
    expect(passwordValidationError("short-pass1")).toContain("at least 12");
    expect(passwordValidationError("")).toContain("at least 12");
    expect(passwordValidationError("twelve-chars")).toBeNull();
    expect(passwordValidationError("a".repeat(256))).toBeNull();
    expect(passwordValidationError("a".repeat(257))).toContain("at most 256");
  });

  it("hashes with Argon2id and verifies only the matching password", async () => {
    const testPassword = "correct-horse-battery";
    const first = await hashPassword(testPassword);
    const second = await hashPassword(testPassword);

    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(first).not.toBe(second);
    await expect(verifyPassword(first, testPassword)).resolves.toBe(true);
    await expect(verifyPassword(first, "wrong-password-123")).resolves.toBe(false);
    await expect(verifyPassword("not-a-hash", testPassword)).resolves.toBe(false);
  });
});

describe("setup token comparison", () => {
  it("compares tokens without leaking length and rejects missing configuration", () => {
    expect(verifySetupToken("configured-token-123456", "configured-token-123456")).toBe(true);
    expect(verifySetupToken("configured-token-123456", "configured-token-123457")).toBe(false);
    expect(verifySetupToken("configured-token-123456", "short")).toBe(false);
    expect(verifySetupToken(undefined, "configured-token-123456")).toBe(false);
    expect(verifySetupToken("", "configured-token-123456")).toBe(false);
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
  });
});

describe("session tokens and login backoff", () => {
  it("generates opaque random tokens and hashes sessions deterministically", () => {
    const token = generateSessionToken();
    const other = generateSessionToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(token).not.toBe(other);
    expect(hashSessionToken(token)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashSessionToken(token)).toBe(hashSessionToken(token));
    expect(hashSessionToken(token)).not.toContain(token);

    const csrf = generateCsrfToken();
    expect(csrf).not.toBe(generateCsrfToken());
    expect(csrf.length).toBeGreaterThanOrEqual(40);
  });

  it("starts exponential backoff after the free attempts and caps the delay", () => {
    const config = { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 2 };
    expect(loginBackoffDelayMs(0, config)).toBe(0);
    expect(loginBackoffDelayMs(1, config)).toBe(0);
    expect(loginBackoffDelayMs(2, config)).toBe(0);
    expect(loginBackoffDelayMs(3, config)).toBe(1_000);
    expect(loginBackoffDelayMs(4, config)).toBe(2_000);
    expect(loginBackoffDelayMs(5, config)).toBe(4_000);
    expect(loginBackoffDelayMs(6, config)).toBe(5_000);
    expect(loginBackoffDelayMs(99, config)).toBe(5_000);
    expect(DEFAULT_SESSION_IDLE_TIMEOUT_MS).toBe(12 * 60 * 60 * 1_000);
    expect(DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS).toBe(7 * 24 * 60 * 60 * 1_000);
    expect(DEFAULT_LOGIN_THROTTLE).toEqual({
      baseDelayMs: 2_000,
      maxDelayMs: 300_000,
      freeAttempts: 2,
    });
  });
});

describe("auth boundary schemas", () => {
  it("normalizes admin email and enforces strict request shapes", () => {
    expect(adminEmailSchema.parse("  Operator@Example.COM ")).toBe("operator@example.com");
    expect(adminEmailSchema.safeParse("not-an-email").success).toBe(false);

    const longEnough = "long-enough-password";
    const setup = adminSetupRequestSchema.parse({
      setupToken: "token",
      email: "Operator@Example.com",
      password: longEnough,
    });
    expect(setup.email).toBe("operator@example.com");
    expect(
      adminSetupRequestSchema.safeParse({
        setupToken: "token",
        email: "operator@example.com",
        password: longEnough,
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      adminLoginRequestSchema.safeParse({
        email: "OPERATOR@example.com",
        password: "anything",
      }),
    ).toMatchObject({ success: true });
    expect(adminLoginRequestSchema.safeParse({ email: "", password: "x" }).success).toBe(false);
  });

  it("accepts only explicit http(s) origins for public origin configuration", () => {
    expect(parsePublicOrigin("https://chartheart.example.com")).toBe(
      "https://chartheart.example.com",
    );
    expect(parsePublicOrigin("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000");
    expect(() => parsePublicOrigin("*")).toThrow(/public origin/i);
    expect(() => parsePublicOrigin("https://*.example.com")).toThrow(/public origin/i);
    expect(() => parsePublicOrigin("ftp://example.com")).toThrow(/public origin/i);
    expect(() => parsePublicOrigin("https://user:pass@example.com")).toThrow(/public origin/i);
    expect(() => parsePublicOrigin("https://example.com/path")).toThrow(/public origin/i);
    expect(() => parsePublicOrigin("https://example.com?x=1")).toThrow(/public origin/i);
  });
});
