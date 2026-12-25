import type { FastifyInstance } from "fastify";
import type { ChartWorkspaceStore } from "@chartheart/db";
import {
  CHART_WORKSPACE_PATH,
  CHART_WORKSPACE_SCHEMA_VERSION,
  chartWorkspaceResponseSchema,
  chartWorkspaceSaveResponseSchema,
  chartWorkspaceStateSchema,
  type AuditStore,
  type ChartWorkspaceResponse,
  type ChartWorkspaceSaveResponse,
  type Logger,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "../auth.js";

export interface ChartWorkspaceRoutesOptions {
  readonly store: ChartWorkspaceStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
}

const CHART_WORKSPACE_BODY_LIMIT_BYTES = 256 * 1024;

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function invalidResponse(
  reason: "invalid_state" | "unsupported_schema_version",
  updatedAt: string,
  storedSchemaVersion: number | null,
): ChartWorkspaceResponse {
  return chartWorkspaceResponseSchema.parse({
    schemaVersion: CHART_WORKSPACE_SCHEMA_VERSION,
    status: "invalid",
    state: null,
    updatedAt,
    reason,
    storedSchemaVersion,
  });
}

export function registerChartWorkspaceRoutes(
  app: FastifyInstance,
  options: ChartWorkspaceRoutesOptions,
): void {
  const { store, auditStore, clock, logger } = options;

  app.get(CHART_WORKSPACE_PATH, async (request, reply) => {
    const operatorEmail = getRequestAdminEmail(request);
    const record = await store.getWorkspace(operatorEmail);
    if (record === null) {
      const body: ChartWorkspaceResponse = chartWorkspaceResponseSchema.parse({
        schemaVersion: CHART_WORKSPACE_SCHEMA_VERSION,
        status: "empty",
        state: null,
        updatedAt: null,
        reason: null,
        storedSchemaVersion: null,
      });
      return reply.code(200).send(body);
    }
    if (record.schemaVersion !== CHART_WORKSPACE_SCHEMA_VERSION) {
      logger.warn(
        {
          service: "app",
          event: "chart.workspace.unsupported_version",
          storedSchemaVersion: record.schemaVersion,
        },
        "persisted chart workspace uses an unsupported schema version",
      );
      return reply
        .code(200)
        .send(
          invalidResponse(
            "unsupported_schema_version",
            record.updatedAt,
            record.schemaVersion,
          ),
        );
    }
    const parsed = chartWorkspaceStateSchema.safeParse(record.state);
    if (!parsed.success) {
      logger.warn(
        {
          service: "app",
          event: "chart.workspace.invalid_state",
          storedSchemaVersion: record.schemaVersion,
        },
        "persisted chart workspace failed schema validation",
      );
      return reply
        .code(200)
        .send(invalidResponse("invalid_state", record.updatedAt, null));
    }
    const body: ChartWorkspaceResponse = {
      schemaVersion: CHART_WORKSPACE_SCHEMA_VERSION,
      status: "ok",
      state: parsed.data,
      updatedAt: record.updatedAt,
      reason: null,
      storedSchemaVersion: null,
    };
    return reply.code(200).send(chartWorkspaceResponseSchema.parse(body));
  });

  app.put(
    CHART_WORKSPACE_PATH,
    { bodyLimit: CHART_WORKSPACE_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const parsed = chartWorkspaceStateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: {
            code: "validation_error",
            message:
              "Request body must be a valid Chartheart chart workspace state document.",
          },
        });
      }
      const operatorEmail = getRequestAdminEmail(request);
      const actor = `admin:${operatorEmail}`;
      const occurredAt = safeIso(clock);
      const record = await store.saveWorkspace({
        operatorEmail,
        schemaVersion: parsed.data.schemaVersion,
        state: parsed.data,
        updatedAt: occurredAt,
        updatedBy: actor,
      });
      await auditStore.append({
        actor,
        action: "chart.workspace.saved",
        provider: null,
        outcome: "replaced",
        occurredAt,
      });
      logger.info(
        {
          service: "app",
          event: "chart.workspace.saved",
          schemaVersion: parsed.data.schemaVersion,
        },
        "chart workspace saved",
      );
      const body: ChartWorkspaceSaveResponse = {
        schemaVersion: CHART_WORKSPACE_SCHEMA_VERSION,
        status: "saved",
        state: parsed.data,
        updatedAt: record.updatedAt,
      };
      return reply.code(200).send(chartWorkspaceSaveResponseSchema.parse(body));
    },
  );
}
