/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test double for the async AuthStore interface */
import { randomUUID } from "node:crypto";
import type {
  AdminRecord,
  AuthStore,
  CreateAdminInput,
  CreateAdminResult,
  CreateSessionInput,
  LoginThrottleRecord,
  RecordLoginFailureInput,
  SessionRecord,
} from "@chartheart/db";
import {
  DEFAULT_LOGIN_THROTTLE,
  DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  loginBackoffDelayMs,
  type AuthRateLimitConfig,
  type AuthRuntimeConfig,
  type LoginThrottleConfig,
} from "@chartheart/shared";

export const TEST_SETUP_TOKEN = "test-setup-token-0123456789";
export const TEST_ORIGIN = "http://localhost:3000";

const TEST_RATE_LIMIT: AuthRateLimitConfig = {
  setup: { max: 1_000, windowMs: 60_000 },
  login: { max: 1_000, windowMs: 60_000 },
};

export interface TestAuthConfigOverrides {
  readonly setupToken?: string | null;
  readonly publicOrigin?: string | null;
  readonly trustProxy?: boolean;
  readonly sessionIdleTimeoutMs?: number;
  readonly sessionAbsoluteTimeoutMs?: number;
  readonly loginThrottle?: LoginThrottleConfig;
  readonly rateLimit?: AuthRateLimitConfig;
}

export function testAuthConfig(
  overrides: TestAuthConfigOverrides = {},
): AuthRuntimeConfig {
  const setupToken =
    overrides.setupToken === null
      ? undefined
      : (overrides.setupToken ?? TEST_SETUP_TOKEN);
  const publicOrigin =
    overrides.publicOrigin === null
      ? undefined
      : (overrides.publicOrigin ?? TEST_ORIGIN);
  const config: {
    setupToken?: string;
    publicOrigin?: string;
    trustProxy: boolean;
    sessionIdleTimeoutMs: number;
    sessionAbsoluteTimeoutMs: number;
    loginThrottle: LoginThrottleConfig;
    rateLimit: AuthRateLimitConfig;
  } = {
    trustProxy: overrides.trustProxy ?? false,
    sessionIdleTimeoutMs:
      overrides.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS,
    sessionAbsoluteTimeoutMs:
      overrides.sessionAbsoluteTimeoutMs ?? DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
    loginThrottle: overrides.loginThrottle ?? DEFAULT_LOGIN_THROTTLE,
    rateLimit: overrides.rateLimit ?? TEST_RATE_LIMIT,
  };
  if (setupToken !== undefined) {
    config.setupToken = setupToken;
  }
  if (publicOrigin !== undefined) {
    config.publicOrigin = publicOrigin;
  }
  return config;
}

export interface MemoryAuthStore extends AuthStore {
  snapshotSessions(): readonly SessionRecord[];
  snapshotAdmins(): readonly AdminRecord[];
  snapshotThrottles(): ReadonlyMap<string, LoginThrottleRecord>;
}

export function createMemoryAuthStore(): MemoryAuthStore {
  let admin: AdminRecord | null = null;
  const sessions = new Map<string, SessionRecord>();
  const throttles = new Map<string, LoginThrottleRecord>();

  return {
    async hasAdmin(): Promise<boolean> {
      return admin !== null;
    },

    async getAdmin(): Promise<AdminRecord | null> {
      return admin === null ? null : { ...admin };
    },

    async createAdmin(input: CreateAdminInput): Promise<CreateAdminResult> {
      if (admin !== null) {
        return "already_exists";
      }
      admin = {
        email: input.email,
        passwordHash: input.passwordHash,
        passwordUpdatedAt: input.now,
        createdAt: input.now,
      };
      return "created";
    },

    async createSession(input: CreateSessionInput): Promise<SessionRecord> {
      if (admin === null) {
        throw new Error("Cannot create a session without an Admin");
      }
      for (const existing of sessions.values()) {
        if (existing.tokenHash === input.tokenHash) {
          throw new Error("Duplicate session token hash");
        }
      }
      const session: SessionRecord = {
        id: randomUUID(),
        tokenHash: input.tokenHash,
        csrfToken: input.csrfToken,
        adminEmail: admin.email,
        createdAt: input.createdAt,
        lastSeenAt: input.lastSeenAt,
        expiresAt: input.expiresAt,
        revokedAt: null,
      };
      sessions.set(session.id, session);
      return { ...session };
    },

    async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
      for (const session of sessions.values()) {
        if (session.tokenHash === tokenHash) {
          return { ...session };
        }
      }
      return null;
    },

    async touchSession(id: string, now: string): Promise<void> {
      const session = sessions.get(id);
      if (session !== undefined && session.revokedAt === null) {
        sessions.set(id, { ...session, lastSeenAt: now });
      }
    },

    async revokeSession(id: string, now: string): Promise<void> {
      const session = sessions.get(id);
      if (session !== undefined) {
        sessions.set(id, { ...session, revokedAt: session.revokedAt ?? now });
      }
    },

    async revokeSessionByTokenHash(tokenHash: string, now: string): Promise<void> {
      for (const [id, session] of sessions) {
        if (session.tokenHash === tokenHash && session.revokedAt === null) {
          sessions.set(id, { ...session, revokedAt: now });
        }
      }
    },

    async revokeAllSessions(now: string): Promise<number> {
      let count = 0;
      for (const [id, session] of sessions) {
        if (session.revokedAt === null) {
          sessions.set(id, { ...session, revokedAt: now });
          count += 1;
        }
      }
      return count;
    },

    async getLoginThrottle(key: string): Promise<LoginThrottleRecord | null> {
      const record = throttles.get(key);
      return record === undefined ? null : { ...record };
    },

    async recordLoginFailure(input: RecordLoginFailureInput): Promise<LoginThrottleRecord> {
      const previous = throttles.get(input.key);
      const failedAttempts = (previous?.failedAttempts ?? 0) + 1;
      const delayMs = loginBackoffDelayMs(failedAttempts, input.throttle);
      const nextAttemptAt =
        delayMs > 0
          ? new Date(new Date(input.now).getTime() + delayMs).toISOString()
          : null;
      const record: LoginThrottleRecord = {
        failedAttempts,
        nextAttemptAt,
        updatedAt: input.now,
      };
      throttles.set(input.key, record);
      return { ...record };
    },

    async resetLoginThrottle(key: string): Promise<void> {
      throttles.delete(key);
    },

    snapshotSessions(): readonly SessionRecord[] {
      return [...sessions.values()].map((session) => ({ ...session }));
    },

    snapshotAdmins(): readonly AdminRecord[] {
      return admin === null ? [] : [{ ...admin }];
    },

    snapshotThrottles(): ReadonlyMap<string, LoginThrottleRecord> {
      return new Map([...throttles.entries()].map(([key, value]) => [key, { ...value }]));
    },
  };
}
