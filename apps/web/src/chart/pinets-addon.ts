import { ApiError, requestJson } from "../api";

export const PINETS_ADDON_STATUS_PATH = "/api/market/chart/pinets/status";

export interface PinetsAddonStatus {
  readonly status: "disabled" | "enabled";
  readonly enabled: boolean;
  readonly addon: string;
  readonly license: string;
  readonly engine: string;
  readonly workerMode: string;
  readonly previewOnly: boolean;
  readonly previewUrl: string | null;
  readonly workerUrl: string | null;
  readonly sourceUrl: string | null;
  readonly version: string | null;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function parsePinetsAddonStatus(value: unknown): PinetsAddonStatus | null {
  if (
    !isRecord(value) ||
    (value.status !== "disabled" && value.status !== "enabled") ||
    typeof value.enabled !== "boolean" ||
    typeof value.addon !== "string" ||
    typeof value.license !== "string" ||
    typeof value.engine !== "string" ||
    typeof value.workerMode !== "string" ||
    typeof value.previewOnly !== "boolean" ||
    !isNullableString(value.previewUrl) ||
    !isNullableString(value.workerUrl) ||
    !isNullableString(value.sourceUrl) ||
    !isNullableString(value.version) ||
    typeof value.message !== "string"
  ) {
    return null;
  }
  if (
    value.status === "enabled" &&
    (value.enabled !== true ||
      value.previewUrl === null ||
      !value.previewUrl.startsWith("/pinets-addon/") ||
      value.license !== "AGPL-3.0-only")
  ) {
    return null;
  }
  if (value.status === "disabled" && (value.enabled !== false || value.previewUrl !== null)) {
    return null;
  }
  return {
    status: value.status,
    enabled: value.enabled,
    addon: value.addon,
    license: value.license,
    engine: value.engine,
    workerMode: value.workerMode,
    previewOnly: value.previewOnly,
    previewUrl: value.previewUrl,
    workerUrl: value.workerUrl,
    sourceUrl: value.sourceUrl,
    version: value.version,
    message: value.message,
  };
}

export async function fetchPinetsAddonStatus(): Promise<PinetsAddonStatus> {
  const body = await requestJson(PINETS_ADDON_STATUS_PATH, { method: "GET" });
  const parsed = parsePinetsAddonStatus(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected PineTS add-on status response.",
    );
  }
  return parsed;
}
