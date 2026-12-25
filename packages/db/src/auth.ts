import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  hashPassword,
  loginBackoffDelayMs,
  passwordValidationError,
  type LoginThrottleConfig,
} from "@chartheart/shared";

export type CreateAdminResult = "created" | "already_exists";

export interface AdminRecord {
  readonly email: string;
  readonly passwordHash: string;
  readonly passwordUpdatedAt: string;
  readonly createdAt: string;
}

export interface SessionRecord {
  readonly id: string;
  readonly tokenHash: string;
  readonly csrfToken: string;
  readonly adminEmail: string;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface CreateSessionInput {
  readonly tokenHash: string;
  readonly csrfToken: string;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
}

export interface LoginThrottleRecord {
  readonly failedAttempts: number;
  readonly nextAttemptAt: string | null;
  readonly updatedAt: string;
}

export interface RecordLoginFailureInput {
  readonly key: string;
  readonly now: string;
  readonly throttle: LoginThrottleConfig;
}

export interface CreateAdminInput {
  readonly email: string;
  readonly passwordHash: string;
  readonly now: string;
}

export interface ResetAdminPasswordResult {
  readonly adminUpdated: true;
  readonly sessionsRevoked: number;
}

export interface AuthStore {
  hasAdmin(): Promise<boolean>;
  getAdmin(): Promise<AdminRecord | null>;
  createAdmin(input: CreateAdminInput): Promise<CreateAdminResult>;
  createSession(input: CreateSessionInput): Promise<SessionRecord>;
  getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  touchSession(id: string, now: string): Promise<void>;
  revokeSession(id: string, now: string): Promise<void>;
  revokeSessionByTokenHash(tokenHash: string, now: string): Promise<void>;
  revokeAllSessions(now: string): Promise<number>;
  getLoginThrottle(key: string): Promise<LoginThrottleRecord | null>;
  recordLoginFailure(input: RecordLoginFailureInput): Promise<LoginThrottleRecord>;
  resetLoginThrottle(key: string): Promise<void>;
}

interface AdminRow {
  email: string;
  password_hash: string;
  password_updated_at: Date | string;
  created_at: Date | string;
}

interface SessionRow {
  id: string;
  token_hash: string;
  csrf_token: string;
  admin_email: string;
  created_at: Date | string;
  last_seen_at: Date | string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

interface ThrottleRow {
  failed_attempts: number;
  next_attempt_at: Date | string | null;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

function mapAdminRow(row: AdminRow): AdminRecord {
  return {
    email: row.email,
    passwordHash: row.password_hash,
    passwordUpdatedAt: toIso(row.password_updated_at),
    createdAt: toIso(row.created_at),
  };
}

function mapSessionRow(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    adminEmail: row.admin_email,
    createdAt: toIso(row.created_at),
    lastSeenAt: toIso(row.last_seen_at),
    expiresAt: toIso(row.expires_at),
    revokedAt: toIsoOrNull(row.revoked_at),
  };
}

function mapThrottleRow(row: ThrottleRow): LoginThrottleRecord {
  return {
    failedAttempts: row.failed_attempts,
    nextAttemptAt: toIsoOrNull(row.next_attempt_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const SESSION_COLUMNS = `
  s.id,
  s.token_hash,
  s.csrf_token,
  a.email AS admin_email,
  s.created_at,
  s.last_seen_at,
  s.expires_at,
  s.revoked_at
`;

export function createPostgresAuthStore(pool: Pool): AuthStore {
  return {
    async hasAdmin(): Promise<boolean> {
      const result = await pool.query<{ present: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM admin_users WHERE id = 1) AS present",
      );
      return result.rows[0]?.present === true;
    },

    async getAdmin(): Promise<AdminRecord | null> {
      const result = await pool.query<AdminRow>(
        `SELECT email, password_hash, password_updated_at, created_at
         FROM admin_users
         WHERE id = 1`,
      );
      const row = result.rows[0];
      return row === undefined ? null : mapAdminRow(row);
    },

    async createAdmin(input: CreateAdminInput): Promise<CreateAdminResult> {
      const result = await pool.query<{ id: number }>(
        `INSERT INTO admin_users (id, email, password_hash, password_updated_at, created_at)
         VALUES (1, $1, $2, $3, $3)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [input.email, input.passwordHash, input.now],
      );
      return result.rowCount === 1 ? "created" : "already_exists";
    },

    async createSession(input: CreateSessionInput): Promise<SessionRecord> {
      const id = randomUUID();
      const result = await pool.query<SessionRow>(
        `WITH inserted AS (
           INSERT INTO sessions (
             id, token_hash, csrf_token, user_id, created_at, last_seen_at, expires_at
           )
           VALUES ($1, $2, $3, 1, $4, $5, $6)
           RETURNING id, token_hash, csrf_token, user_id, created_at, last_seen_at, expires_at, revoked_at
         )
         SELECT ${SESSION_COLUMNS}
         FROM inserted s
         JOIN admin_users a ON a.id = s.user_id`,
        [
          id,
          input.tokenHash,
          input.csrfToken,
          input.createdAt,
          input.lastSeenAt,
          input.expiresAt,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Postgres did not return the created session");
      }
      return mapSessionRow(row);
    },

    async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
      const result = await pool.query<SessionRow>(
        `SELECT ${SESSION_COLUMNS}
         FROM sessions s
         JOIN admin_users a ON a.id = s.user_id
         WHERE s.token_hash = $1`,
        [tokenHash],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapSessionRow(row);
    },

    async touchSession(id: string, now: string): Promise<void> {
      await pool.query(
        `UPDATE sessions
         SET last_seen_at = $2
         WHERE id = $1 AND revoked_at IS NULL`,
        [id, now],
      );
    },

    async revokeSession(id: string, now: string): Promise<void> {
      await pool.query(
        `UPDATE sessions
         SET revoked_at = COALESCE(revoked_at, $2)
         WHERE id = $1`,
        [id, now],
      );
    },

    async revokeSessionByTokenHash(tokenHash: string, now: string): Promise<void> {
      await pool.query(
        `UPDATE sessions
         SET revoked_at = COALESCE(revoked_at, $2)
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash, now],
      );
    },

    async revokeAllSessions(now: string): Promise<number> {
      const result = await pool.query(
        `UPDATE sessions
         SET revoked_at = $1
         WHERE revoked_at IS NULL`,
        [now],
      );
      return result.rowCount ?? 0;
    },

    async getLoginThrottle(key: string): Promise<LoginThrottleRecord | null> {
      const result = await pool.query<ThrottleRow>(
        `SELECT failed_attempts, next_attempt_at, updated_at
         FROM login_throttles
         WHERE throttle_key = $1`,
        [key],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapThrottleRow(row);
    },

    async recordLoginFailure(input: RecordLoginFailureInput): Promise<LoginThrottleRecord> {
      return withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO login_throttles (throttle_key, failed_attempts, next_attempt_at, updated_at)
           VALUES ($1, 0, NULL, $2)
           ON CONFLICT (throttle_key) DO NOTHING`,
          [input.key, input.now],
        );
        const locked = await client.query<{ failed_attempts: number }>(
          `SELECT failed_attempts
           FROM login_throttles
           WHERE throttle_key = $1
           FOR UPDATE`,
          [input.key],
        );
        const failedAttempts = (locked.rows[0]?.failed_attempts ?? 0) + 1;
        const delayMs = loginBackoffDelayMs(failedAttempts, input.throttle);
        const nextAttemptAt =
          delayMs > 0
            ? new Date(new Date(input.now).getTime() + delayMs).toISOString()
            : null;
        const updated = await client.query<ThrottleRow>(
          `UPDATE login_throttles
           SET failed_attempts = $2, next_attempt_at = $3, updated_at = $4
           WHERE throttle_key = $1
           RETURNING failed_attempts, next_attempt_at, updated_at`,
          [input.key, failedAttempts, nextAttemptAt, input.now],
        );
        const row = updated.rows[0];
        if (row === undefined) {
          throw new Error("Postgres did not return the updated login throttle");
        }
        return mapThrottleRow(row);
      });
    },

    async resetLoginThrottle(key: string): Promise<void> {
      await pool.query("DELETE FROM login_throttles WHERE throttle_key = $1", [key]);
    },
  };
}

export async function resetAdminPassword(
  pool: Pool,
  newPassword: string,
  options: { readonly now?: Date | string } = {},
): Promise<ResetAdminPasswordResult> {
  const validationError = passwordValidationError(newPassword);
  if (validationError !== null) {
    throw new Error(validationError);
  }
  const passwordHash = await hashPassword(newPassword);
  const now = (options.now === undefined ? new Date() : new Date(options.now)).toISOString();

  return withTransaction(pool, async (client) => {
    const updated = await client.query<{ id: number }>(
      `UPDATE admin_users
       SET password_hash = $1, password_updated_at = $2
       WHERE id = 1
       RETURNING id`,
      [passwordHash, now],
    );
    if (updated.rowCount !== 1) {
      throw new Error("Admin account is not set up yet");
    }
    const revoked = await client.query(
      `UPDATE sessions
       SET revoked_at = $1
       WHERE revoked_at IS NULL`,
      [now],
    );
    await client.query("DELETE FROM login_throttles");
    return { adminUpdated: true, sessionsRevoked: revoked.rowCount ?? 0 };
  });
}
