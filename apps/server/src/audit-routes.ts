import type { FastifyInstance, FastifyReply } from "fastify";
import {
  AUDIT_EXPORT_MAX_EVENTS,
  AUDIT_QUERY_DEFAULT_LIMIT,
  auditExportResponseSchema,
  auditListResponseSchema,
  auditQuerySchema,
  type AuditQueryFilters,
  type AuditQueryStore,
  type Logger,
} from "@chartheart/shared";

export interface AuditRoutesOptions {
  readonly queryStore: AuditQueryStore;
  readonly clock: () => Date;
  readonly logger: Logger;
}

function filtersFromQuery(
  query: ReturnType<typeof auditQuerySchema.parse>,
): AuditQueryFilters {
  return {
    ...(query.category === undefined ? {} : { category: query.category }),
    ...(query.action === undefined ? {} : { action: query.action }),
    ...(query.provider === undefined ? {} : { provider: query.provider }),
    ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
    ...(query.from === undefined ? {} : { from: query.from }),
    ...(query.to === undefined ? {} : { to: query.to }),
  };
}

function sendValidationError(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).send({
    error: { code: "validation_error", message },
  });
}

export function registerAuditRoutes(
  app: FastifyInstance,
  options: AuditRoutesOptions,
): void {
  const { queryStore, clock, logger } = options;

  app.get("/api/audit/events", async (request, reply) => {
    const parsed = auditQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return sendValidationError(
        reply,
        "Audit query filters are invalid. Use category, action, provider, outcome, ISO from/to timestamps and bounded limit/offset.",
      );
    }
    const limit = parsed.data.limit ?? AUDIT_QUERY_DEFAULT_LIMIT;
    const offset = parsed.data.offset ?? 0;
    try {
      const result = await queryStore.list(
        filtersFromQuery(parsed.data),
        limit,
        offset,
      );
      const response = auditListResponseSchema.parse({
        schemaVersion: 1,
        events: result.events,
        total: result.total,
        limit,
        offset,
      });
      return reply.code(200).send(response);
    } catch (error) {
      logger.error(
        {
          service: "app",
          event: "audit.query_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "audit query failed",
      );
      return reply.code(500).send({
        error: {
          code: "audit_query_failed",
          message: "The Audit Log could not be queried.",
        },
      });
    }
  });

  app.get("/api/audit/export", async (request, reply) => {
    const parsed = auditQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return sendValidationError(
        reply,
        "Audit export filters are invalid. Use category, action, provider, outcome and ISO from/to timestamps.",
      );
    }
    const filters = filtersFromQuery(parsed.data);
    try {
      const result = await queryStore.exportEvents(
        filters,
        AUDIT_EXPORT_MAX_EVENTS,
      );
      const exportedAt = clock().toISOString();
      const response = auditExportResponseSchema.parse({
        schemaVersion: 1,
        exportedAt,
        filters,
        count: result.events.length,
        truncated: result.truncated,
        events: result.events,
      });
      const filename = `chartheart-audit-${exportedAt.replace(/[:.]/g, "-")}.json`;
      return reply
        .header("content-type", "application/json; charset=utf-8")
        .header("content-disposition", `attachment; filename="${filename}"`)
        .header("cache-control", "no-store")
        .code(200)
        .send(response);
    } catch (error) {
      logger.error(
        {
          service: "app",
          event: "audit.export_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "audit export failed",
      );
      return reply.code(500).send({
        error: {
          code: "audit_export_failed",
          message: "The Audit Log could not be exported.",
        },
      });
    }
  });
}
