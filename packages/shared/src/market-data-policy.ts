import { z } from "zod";
import { ProviderDataError } from "./market-errors.js";

export const DATA_ORIGINS = ["provider", "fixture", "demo"] as const;

export type DataOrigin = (typeof DATA_ORIGINS)[number];

export interface DataProvenance {
  readonly origin: DataOrigin;
  readonly label: string | null;
}

export const dataProvenanceSchema = z
  .object({
    origin: z.enum(DATA_ORIGINS),
    label: z.string().min(1).max(160).nullable(),
  })
  .strict()
  .superRefine((provenance, context) => {
    if (
      provenance.origin !== "provider" &&
      (provenance.label === null || provenance.label.trim().length === 0)
    ) {
      context.addIssue({
        code: "custom",
        path: ["label"],
        message: "Demo and fixture data require an explicit label",
      });
    }
  });

export interface DataPolicyOptions {
  /**
   * Explicit test/demo opt-in. Production paths never set this flag, so
   * labelled fixture and demo data are rejected there as well.
   */
  readonly allowNonProductionData?: boolean;
}

export interface DataProvenanceInput extends DataPolicyOptions {
  readonly dataOrigin?: DataOrigin;
  readonly demoLabel?: string | null;
}

export function assertDataProvenanceAllowed(
  provenance: DataProvenance,
  options: DataPolicyOptions = {},
): DataProvenance {
  if (!(DATA_ORIGINS as readonly string[]).includes(provenance.origin)) {
    throw new ProviderDataError({
      code: "invalid_payload",
      reason: "invalid_metadata",
      message: "Market data origin is invalid; the payload was rejected.",
      retryable: false,
    });
  }
  if (provenance.origin === "provider") {
    return { origin: "provider", label: null };
  }
  const label = provenance.label?.trim() ?? "";
  if (label.length === 0) {
    throw new ProviderDataError({
      code: "fixture_data_forbidden",
      reason: "unlabelled_fixture",
      message:
        "Fixture or demo market data must carry an explicit label; the payload was rejected.",
      retryable: false,
    });
  }
  if (options.allowNonProductionData !== true) {
    throw new ProviderDataError({
      code: "fixture_data_forbidden",
      reason:
        provenance.origin === "fixture"
          ? "fixture_in_production"
          : "demo_in_production",
      message:
        "Fixture or demo market data is not allowed in production data paths; the payload was rejected.",
      retryable: false,
    });
  }
  return { origin: provenance.origin, label };
}

export function resolveDataProvenance(input: DataProvenanceInput = {}): DataProvenance {
  const origin = input.dataOrigin ?? "provider";
  return assertDataProvenanceAllowed(
    { origin, label: input.demoLabel ?? null },
    input,
  );
}
