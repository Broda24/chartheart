import type { FastifyInstance, FastifyReply } from "fastify";
import {
  CONTROL_KILL_SWITCH_PATH,
  CONTROL_PROVIDERS_PATH,
  CONTROL_STATE_PATH,
  controlStateResponseSchema,
  killSwitchUpdateRequestSchema,
  killSwitchUpdateResponseSchema,
  providerControlUpdateRequestSchema,
  providerControlUpdateResponseSchema,
  providerIdSchema,
  type AuditStore,
  type CancelledBacktestRecord,
  type ControlStateResponse,
  type ControlStore,
  type KillSwitchState,
  type KillSwitchUpdateResponse,
  type Logger,
  type ProviderControlState,
  type ProviderId,
  type ProviderStatus,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "./auth.js";
import { SettingsHttpError, type ProviderSettingsService } from "./settings.js";

export interface RunControl {
  isKillSwitchPaused(): Promise<boolean>;
  registerAbortController(controller: AbortController): () => void;
}

export interface ControlServiceOptions {
  readonly controlStore: ControlStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly cancelBacktests?: (input: {
    readonly now: string;
    readonly actor: string;
  }) => Promise<readonly CancelledBacktestRecord[]>;
}

export interface KillSwitchUpdateResult {
  readonly killSwitch: KillSwitchState;
  readonly cancelledBacktests: number;
}

export function createInMemoryControlStore(): ControlStore {
  let killSwitch: KillSwitchState = {
    paused: false,
    updatedAt: new Date(0).toISOString(),
    updatedBy: "system",
  };
  const providers = new Map<ProviderId, ProviderControlState>();
  return {
    getKillSwitch(): Promise<KillSwitchState> {
      return Promise.resolve({ ...killSwitch });
    },
    setKillSwitch(input): Promise<KillSwitchState> {
      killSwitch = {
        paused: input.paused,
        updatedAt: input.now,
        updatedBy: input.updatedBy,
      };
      return Promise.resolve({ ...killSwitch });
    },
    listProviderControls(): Promise<readonly ProviderControlState[]> {
      return Promise.resolve(
        [...providers.values()]
          .map((entry) => ({ ...entry }))
          .sort((left, right) => left.provider.localeCompare(right.provider)),
      );
    },
    setProviderDisabled(input): Promise<ProviderControlState> {
      const record: ProviderControlState = {
        provider: input.provider,
        disabled: input.disabled,
        updatedAt: input.now,
        updatedBy: input.updatedBy,
      };
      providers.set(input.provider, record);
      return Promise.resolve({ ...record });
    },
    isKillSwitchPaused(): Promise<boolean> {
      return Promise.resolve(killSwitch.paused);
    },
    isProviderDisabled(provider): Promise<boolean> {
      return Promise.resolve(providers.get(provider)?.disabled === true);
    },
  };
}

export class ControlService implements RunControl {
  readonly #controlStore: ControlStore;
  readonly #auditStore: AuditStore;
  readonly #clock: () => Date;
  readonly #logger: Logger;
  readonly #cancelBacktests:
    | ((input: {
        readonly now: string;
        readonly actor: string;
      }) => Promise<readonly CancelledBacktestRecord[]>)
    | undefined;
  readonly #controllers = new Set<AbortController>();

  constructor(options: ControlServiceOptions) {
    this.#controlStore = options.controlStore;
    this.#auditStore = options.auditStore;
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#cancelBacktests = options.cancelBacktests;
  }

  async #appendAudit(
    input: Parameters<AuditStore["append"]>[0],
  ): Promise<void> {
    try {
      await this.#auditStore.append(input);
    } catch (error) {
      this.#logger.error(
        {
          service: "app",
          event: "control.audit_failed",
          action: input.action,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "could not append control audit event",
      );
    }
  }

  isKillSwitchPaused(): Promise<boolean> {
    return this.#controlStore.isKillSwitchPaused();
  }

  isProviderDisabled(provider: ProviderId): Promise<boolean> {
    return this.#controlStore.isProviderDisabled(provider);
  }

  registerAbortController(controller: AbortController): () => void {
    this.#controllers.add(controller);
    return () => {
      this.#controllers.delete(controller);
    };
  }

  abortActiveRuns(): void {
    const controllers = [...this.#controllers];
    this.#controllers.clear();
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        // Best-effort abort.
      }
    }
  }

  async getState(): Promise<ControlStateResponse> {
    const [killSwitch, providers] = await Promise.all([
      this.#controlStore.getKillSwitch(),
      this.#controlStore.listProviderControls(),
    ]);
    return controlStateResponseSchema.parse({
      schemaVersion: 1,
      killSwitch,
      providers,
    });
  }

  async setKillSwitch(
    actor: string,
    paused: boolean,
  ): Promise<KillSwitchUpdateResult> {
    const now = this.#clock().toISOString();
    const state = await this.#controlStore.setKillSwitch({
      paused,
      updatedBy: actor,
      now,
    });
    let cancelled: readonly CancelledBacktestRecord[] = [];
    if (paused && this.#cancelBacktests !== undefined) {
      try {
        cancelled = await this.#cancelBacktests({ now, actor });
      } catch (error) {
        this.#logger.error(
          {
            service: "app",
            event: "control.cancel_backtests_failed",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "could not cancel queued/running backtests for the Kill Switch",
        );
      }
    }
    await this.#appendAudit({
      actor,
      action: paused ? "kill_switch.enabled" : "kill_switch.disabled",
      provider: null,
      outcome: paused ? "enabled" : "disabled",
      occurredAt: now,
      metadata: {
        state: paused ? "enabled" : "disabled",
        reason: "manual",
        ...(paused ? { cancelledBacktests: cancelled.length } : {}),
      },
    });
    for (const record of cancelled) {
      await this.#appendAudit({
        actor,
        action: "quant.backtest.cancelled",
        provider: null,
        outcome: "cancelled",
        occurredAt: now,
        metadata: {
          backtestId: record.backtestId,
          approvalId: record.approvalId,
          planId: record.planId,
          runId: record.runId,
          planHash: record.planHash,
          snapshotHash: record.snapshotHash,
          symbol: record.symbol,
          timeframe: record.timeframe,
          barCount: record.barCount,
          failureCode: "kill_switch_active",
          status: "aborted",
        },
      });
    }
    if (paused) {
      this.abortActiveRuns();
    }
    return { killSwitch: state, cancelledBacktests: cancelled.length };
  }

  async setProviderDisabled(
    actor: string,
    provider: ProviderId,
    disabled: boolean,
  ): Promise<ProviderControlState> {
    const now = this.#clock().toISOString();
    const control = await this.#controlStore.setProviderDisabled({
      provider,
      disabled,
      updatedBy: actor,
      now,
    });
    await this.#appendAudit({
      actor,
      action: disabled ? "provider.disabled" : "provider.enabled",
      provider,
      outcome: disabled ? "disabled" : "enabled",
      occurredAt: now,
      metadata: {
        state: disabled ? "disabled" : "enabled",
        reason: "manual",
      },
    });
    return control;
  }
}

function sendControlError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SettingsHttpError) {
    return reply.code(error.statusCode).send({
      error: { code: error.code, message: error.message },
    });
  }
  throw error;
}

function providerParam(request: { readonly params: unknown }): unknown {
  const params = request.params;
  if (typeof params === "object" && params !== null && "provider" in params) {
    return (params as { provider?: unknown }).provider;
  }
  return undefined;
}

export interface ControlRoutesOptions {
  readonly controlService: ControlService;
  readonly settingsService: ProviderSettingsService;
  readonly logger: Logger;
}

export function registerControlRoutes(
  app: FastifyInstance,
  options: ControlRoutesOptions,
): void {
  const { controlService, settingsService, logger } = options;

  app.get(CONTROL_STATE_PATH, async (_request, reply) => {
    return reply.code(200).send(await controlService.getState());
  });

  app.post(CONTROL_KILL_SWITCH_PATH, async (request, reply) => {
    const parsed = killSwitchUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Request body must include a boolean paused value.",
        },
      });
    }
    const actor = `admin:${getRequestAdminEmail(request)}`;
    try {
      const result = await controlService.setKillSwitch(actor, parsed.data.paused);
      const response: KillSwitchUpdateResponse = killSwitchUpdateResponseSchema.parse({
        schemaVersion: 1,
        killSwitch: result.killSwitch,
        cancelledBacktests: result.cancelledBacktests,
      });
      return reply.code(200).send(response);
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "control.kill_switch.update_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Kill Switch update failed",
      );
      return sendControlError(reply, error);
    }
  });

  app.post(`${CONTROL_PROVIDERS_PATH}/:provider`, async (request, reply) => {
    const parsedProvider = providerIdSchema.safeParse(providerParam(request));
    if (!parsedProvider.success) {
      return reply.code(404).send({
        error: { code: "unknown_provider", message: "Unknown provider" },
      });
    }
    const parsedBody = providerControlUpdateRequestSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Request body must include a boolean disabled value.",
        },
      });
    }
    const actor = `admin:${getRequestAdminEmail(request)}`;
    try {
      const control = await controlService.setProviderDisabled(
        actor,
        parsedProvider.data,
        parsedBody.data.disabled,
      );
      const settings = await settingsService.getSettings();
      const provider: ProviderStatus | undefined = settings.providers.find(
        (entry) => entry.id === parsedProvider.data,
      );
      if (provider === undefined) {
        throw new Error("Updated provider is missing from settings response");
      }
      const response = providerControlUpdateResponseSchema.parse({
        schemaVersion: 1,
        provider,
        control,
      });
      return reply.code(200).send(response);
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "control.provider.update_failed",
          provider: parsedProvider.data,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "provider control update failed",
      );
      return sendControlError(reply, error);
    }
  });
}
