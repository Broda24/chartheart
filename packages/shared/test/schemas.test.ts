import { describe, expect, it } from "vitest";
import {
  healthResponseSchema,
  jobRecordSchema,
  parseJobPayload,
  parseJobResult,
} from "@chartheart/shared";

const validJobRecord = {
  id: "7f1f9c3e-5d1c-4f5e-9d3a-0b6f4f1a2c3d",
  type: "smoke",
  payload: { message: "hello" },
  status: "queued",
  attempts: 0,
  maxAttempts: 3,
  availableAt: "2026-12-25T10:00:00.000Z",
  lockedAt: null,
  lockedBy: null,
  lastError: null,
  result: null,
  createdAt: "2026-12-25T10:00:00.000Z",
  updatedAt: "2026-12-25T10:00:00.000Z",
  completedAt: null,
} as const;

describe("shared boundary schemas", () => {
  it("validates health response payloads and rejects unexpected fields", () => {
    const health = {
      status: "ok",
      service: "app",
      app: "Chartheart",
      checks: { api: "ok", database: "ok" },
      timestamp: "2026-12-25T10:00:00.000Z",
    };

    expect(healthResponseSchema.parse(health)).toEqual(health);
    expect(
      healthResponseSchema.safeParse({ ...health, checks: { api: "ok", database: "bogus" } })
        .success,
    ).toBe(false);
    expect(healthResponseSchema.safeParse({ ...health, extra: true }).success).toBe(false);
    expect(
      healthResponseSchema.safeParse({ ...health, timestamp: "not-a-timestamp" }).success,
    ).toBe(false);
  });

  it("validates job payloads and results at the queue boundary", () => {
    expect(parseJobPayload("smoke", { message: "  smoke job  " })).toEqual({
      message: "smoke job",
    });
    expect(() => parseJobPayload("smoke", { message: "" })).toThrow();
    expect(() => parseJobPayload("smoke", { message: "ok", extra: 1 })).toThrow();

    expect(
      parseJobResult("smoke", { echoedMessage: "smoke job", processedBy: "worker-1" }),
    ).toEqual({ echoedMessage: "smoke job", processedBy: "worker-1" });
    expect(() => parseJobResult("smoke", { echoedMessage: "x", processedBy: "" })).toThrow();

    expect(jobRecordSchema.parse(validJobRecord)).toEqual(validJobRecord);
    expect(jobRecordSchema.safeParse({ ...validJobRecord, id: "not-a-uuid" }).success).toBe(false);
    expect(jobRecordSchema.safeParse({ ...validJobRecord, status: "unknown" }).success).toBe(
      false,
    );
  });
});
