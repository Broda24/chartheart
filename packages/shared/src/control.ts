import { z } from "zod";
import {
  providerIdSchema,
  providerStatusSchema,
  type ProviderId,
} from "./providers.js";

export const CONTROL_STATE_PATH = "/api/control/state";
export const CONTROL_KILL_SWITCH_PATH = "/api/control/kill-switch";
export const CONTROL_PROVIDERS_PATH = "/api/control/providers";

export const KILL_SWITCH_ACTIVE_CODE = "kill_switch_active" as const;
export const PROVIDER_DISABLED_CODE = "provider_disabled" as const;

export const KILL_SWITCH_ACTIVE_MESSAGE =
  "The global Kill Switch is active. AI chat, tools, Daily Brief generation and backtests are paused; re-enable it manually in the Admin UI or CLI.";

export function providerDisabledMessage(providerName: string): string {
  return `${providerName} is disabled in Settings. Re-enable it to use this provider.`;
}

export const killSwitchStateSchema = z
  .object({
    paused: z.boolean(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().min(1).max(320),
  })
  .strict();

export type KillSwitchState = z.infer<typeof killSwitchStateSchema>;

export const providerControlSchema = z
  .object({
    provider: providerIdSchema,
    disabled: z.boolean(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().min(1).max(320),
  })
  .strict();

export type ProviderControlState = z.infer<typeof providerControlSchema>;

export const controlStateResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    killSwitch: killSwitchStateSchema,
    providers: z.array(providerControlSchema).max(64),
  })
  .strict();

export type ControlStateResponse = z.infer<typeof controlStateResponseSchema>;

export const killSwitchUpdateRequestSchema = z
  .object({
    paused: z.boolean(),
  })
  .strict();

export type KillSwitchUpdateRequest = z.infer<
  typeof killSwitchUpdateRequestSchema
>;

export const killSwitchUpdateResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    killSwitch: killSwitchStateSchema,
    cancelledBacktests: z.number().int().min(0).max(1_000_000),
  })
  .strict();

export type KillSwitchUpdateResponse = z.infer<
  typeof killSwitchUpdateResponseSchema
>;

export const providerControlUpdateRequestSchema = z
  .object({
    disabled: z.boolean(),
  })
  .strict();

export type ProviderControlUpdateRequest = z.infer<
  typeof providerControlUpdateRequestSchema
>;

export const providerControlUpdateResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    provider: providerStatusSchema,
    control: providerControlSchema,
  })
  .strict();

export type ProviderControlUpdateResponse = z.infer<
  typeof providerControlUpdateResponseSchema
>;

export interface CancelledBacktestRecord {
  readonly backtestId: string;
  readonly approvalId: string;
  readonly planId: string;
  readonly runId: string;
  readonly planHash: string;
  readonly snapshotHash: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly barCount: number;
}

export interface ControlStore {
  getKillSwitch(): Promise<KillSwitchState>;
  setKillSwitch(input: {
    readonly paused: boolean;
    readonly updatedBy: string;
    readonly now: string;
  }): Promise<KillSwitchState>;
  listProviderControls(): Promise<readonly ProviderControlState[]>;
  setProviderDisabled(input: {
    readonly provider: ProviderId;
    readonly disabled: boolean;
    readonly updatedBy: string;
    readonly now: string;
  }): Promise<ProviderControlState>;
  isKillSwitchPaused(): Promise<boolean>;
  isProviderDisabled(provider: ProviderId): Promise<boolean>;
}
