import type { FastifyInstance } from "fastify";
import type { ChartLayoutStore } from "@chartheart/db";
import {
  CHART_SAVED_LAYOUT_PATH,
  CHART_SAVED_LAYOUT_SCHEMA_VERSION,
  chartSavedLayoutDeleteResponseSchema,
  chartSavedLayoutDocumentSchema,
  chartSavedLayoutListResponseSchema,
  chartSavedLayoutSaveResponseSchema,
  chartSavedLayoutSchema,
  type AuditStore,
  type ChartSavedLayout,
  type ChartSavedLayoutDeleteResponse,
  type ChartSavedLayoutListResponse,
  type ChartSavedLayoutSaveResponse,
  type Logger,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "../auth.js";

export interface ChartLayoutRoutesOptions {
  readonly store: ChartLayoutStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
}

const CHART_LAYOUT_BODY_LIMIT_BYTES = 128 * 1024;
const MAX_SAVED_LAYOUTS = 24;
const LAYOUT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function pathLayoutId(params: unknown): string | null {
  if (
    typeof params !== "object" ||
    params === null ||
    !("id" in params) ||
    typeof (params as { id?: unknown }).id !== "string"
  ) {
    return null;
  }
  const id = (params as { id: string }).id;
  return LAYOUT_ID_PATTERN.test(id) ? id : null;
}

export function registerChartLayoutRoutes(
  app: FastifyInstance,
  options: ChartLayoutRoutesOptions,
): void {
  const { store, auditStore, clock, logger } = options;

  app.get(CHART_SAVED_LAYOUT_PATH, async (request, reply) => {
    const operatorEmail = getRequestAdminEmail(request);
    const records = await store.listLayouts(operatorEmail);
    const layouts: ChartSavedLayout[] = [];
    let invalidCount = 0;
    for (const record of records) {
      if (record.schemaVersion !== CHART_SAVED_LAYOUT_SCHEMA_VERSION) {
        invalidCount += 1;
        logger.warn(
          {
            service: "app",
            event: "chart.layout.unsupported_version",
            storedSchemaVersion: record.schemaVersion,
          },
          "persisted chart layout uses an unsupported schema version",
        );
        continue;
      }
      const parsed = chartSavedLayoutDocumentSchema.safeParse(record.state);
      if (
        !parsed.success ||
        parsed.data.id !== record.layoutId ||
        parsed.data.schemaVersion !== record.schemaVersion
      ) {
        invalidCount += 1;
        logger.warn(
          {
            service: "app",
            event: "chart.layout.invalid_state",
            storedSchemaVersion: record.schemaVersion,
          },
          "persisted chart layout failed schema validation",
        );
        continue;
      }
      const candidate = {
        schemaVersion: parsed.data.schemaVersion,
        id: parsed.data.id,
        name: parsed.data.name,
        layout: parsed.data.layout,
        activeCellId: parsed.data.activeCellId,
        cells: parsed.data.cells,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      };
      const layout = chartSavedLayoutSchema.safeParse(candidate);
      if (!layout.success) {
        invalidCount += 1;
        continue;
      }
      layouts.push(layout.data);
    }
    const body: ChartSavedLayoutListResponse =
      chartSavedLayoutListResponseSchema.parse({
        schemaVersion: CHART_SAVED_LAYOUT_SCHEMA_VERSION,
        layouts,
        invalidCount,
      });
    return reply.code(200).send(body);
  });

  app.put(
    `${CHART_SAVED_LAYOUT_PATH}/:id`,
    { bodyLimit: CHART_LAYOUT_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const layoutId = pathLayoutId(request.params);
      if (layoutId === null) {
        return reply.code(400).send({
          error: {
            code: "validation_error",
            message: "Saved layout id must match [A-Za-z0-9_-]{1,64}.",
          },
        });
      }
      const parsed = chartSavedLayoutDocumentSchema.safeParse(request.body);
      if (!parsed.success || parsed.data.id !== layoutId) {
        return reply.code(400).send({
          error: {
            code: "validation_error",
            message:
              "Request body must be a valid saved chart layout document matching the layout id.",
          },
        });
      }
      const operatorEmail = getRequestAdminEmail(request);
      const actor = `admin:${operatorEmail}`;
      const occurredAt = safeIso(clock);
      const existingRecords = await store.listLayouts(operatorEmail);
      const existing = existingRecords.find(
        (record) => record.layoutId === layoutId,
      );
      if (existing === undefined && existingRecords.length >= MAX_SAVED_LAYOUTS) {
        return reply.code(400).send({
          error: {
            code: "layout_limit_reached",
            message: `At most ${String(MAX_SAVED_LAYOUTS)} saved chart layouts are supported.`,
          },
        });
      }
      const createdAt = existing?.createdAt ?? occurredAt;
      const record = await store.saveLayout({
        operatorEmail,
        layoutId,
        schemaVersion: parsed.data.schemaVersion,
        state: parsed.data,
        createdAt,
        updatedAt: occurredAt,
        updatedBy: actor,
      });
      const layout = chartSavedLayoutSchema.parse({
        ...parsed.data,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      const outcome = existing === undefined ? "created" : "replaced";
      await auditStore.append({
        actor,
        action: "chart.layout.saved",
        provider: null,
        outcome,
        occurredAt,
        metadata: {
          layoutId,
          layout: parsed.data.layout,
          cellCount: parsed.data.cells.length,
        },
      });
      logger.info(
        {
          service: "app",
          event: "chart.layout.saved",
          layoutId,
          layout: parsed.data.layout,
          outcome,
        },
        "chart layout saved",
      );
      const body: ChartSavedLayoutSaveResponse =
        chartSavedLayoutSaveResponseSchema.parse({
          schemaVersion: CHART_SAVED_LAYOUT_SCHEMA_VERSION,
          status: "saved",
          layout,
        });
      return reply.code(200).send(body);
    },
  );

  app.delete(`${CHART_SAVED_LAYOUT_PATH}/:id`, async (request, reply) => {
    const layoutId = pathLayoutId(request.params);
    if (layoutId === null) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Saved layout id must match [A-Za-z0-9_-]{1,64}.",
        },
      });
    }
    const operatorEmail = getRequestAdminEmail(request);
    const actor = `admin:${operatorEmail}`;
    const occurredAt = safeIso(clock);
    const removed = await store.deleteLayout(operatorEmail, layoutId);
    if (!removed) {
      return reply.code(404).send({
        error: {
          code: "not_found",
          message: "Saved chart layout was not found.",
        },
      });
    }
    await auditStore.append({
      actor,
      action: "chart.layout.deleted",
      provider: null,
      outcome: "deleted",
      occurredAt,
      metadata: { layoutId },
    });
    logger.info(
      { service: "app", event: "chart.layout.deleted", layoutId },
      "chart layout deleted",
    );
    const body: ChartSavedLayoutDeleteResponse =
      chartSavedLayoutDeleteResponseSchema.parse({
        schemaVersion: CHART_SAVED_LAYOUT_SCHEMA_VERSION,
        status: "deleted",
        id: layoutId,
      });
    return reply.code(200).send(body);
  });
}
