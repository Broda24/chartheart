import { createHash } from "node:crypto";

function canonicalize(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Snapshot values must be finite numbers");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => canonicalize(entry));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry === undefined) {
        continue;
      }
      ordered[key] = canonicalize(entry);
    }
    return ordered;
  }
  throw new TypeError(`Unsupported snapshot value type: ${typeof value}`);
}

/** Deterministic JSON with recursively sorted object keys. */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** SHA-256 content identity for canonical market snapshots. */
export function createSnapshotIdentity(value: unknown): {
  readonly snapshotHash: string;
  readonly snapshotId: string;
} {
  const snapshotHash = createHash("sha256")
    .update(canonicalJsonStringify(value), "utf8")
    .digest("hex");
  return { snapshotHash, snapshotId: `sha256:${snapshotHash}` };
}
