import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  QUANT_APPROVALS_PATH,
  QUANT_BACKTESTS_PATH,
  quantApprovalDecisionRequestSchema,
  type Logger,
} from "@chartheart/shared";
import { getRequestContext } from "../auth.js";
import { SettingsHttpError } from "../settings.js";
import { QuantHttpError } from "./errors.js";
import type { QuantStrategyService } from "./strategy.js";

const DECISION_BODY_LIMIT_BYTES = 8 * 1024;
const idSchema = z.uuid();

export interface QuantStrategyRoutesOptions {
  readonly service: QuantStrategyService;
  readonly logger: Logger;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply
    .header("cache-control", "no-store")
    .code(statusCode)
    .send({
      error: { code, message },
    });
}

function sendStrategyError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof QuantHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  if (error instanceof SettingsHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  throw error;
}

function parseId(raw: unknown): string | null {
  const parsed = idSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function registerQuantStrategyRoutes(
  app: FastifyInstance,
  options: QuantStrategyRoutesOptions,
): void {
  const { service, logger } = options;

  app.get(`${QUANT_APPROVALS_PATH}/:id`, async (request, reply) => {
    const approvalId = parseId((request.params as { id?: string }).id);
    if (approvalId === null) {
      return sendError(reply, 400, "validation_error", "Approval id must be a UUID.");
    }
    const context = getRequestContext(request);
    try {
      const response = await service.getApprovalView({
        operatorEmail: context.adminEmail,
        sessionId: context.sessionId,
        approvalId,
      });
      return reply.header("cache-control", "no-store").code(200).send(response);
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "quant.approval.get_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Quant approval lookup failed",
      );
      return sendStrategyError(reply, error);
    }
  });

  const handleDecision = async (
    request: FastifyRequest,
    reply: FastifyReply,
    decision: "approve" | "deny",
  ): Promise<FastifyReply> => {
    const approvalId = parseId((request.params as { id?: string }).id);
    if (approvalId === null) {
      return sendError(reply, 400, "validation_error", "Approval id must be a UUID.");
    }
    const parsedBody = quantApprovalDecisionRequestSchema.safeParse(
      request.body === undefined || request.body === null ? {} : request.body,
    );
    if (!parsedBody.success) {
      return sendError(
        reply,
        400,
        "validation_error",
        "Request body must include the bound planHash, argsHash, runId and toolCallId.",
      );
    }
    const context = getRequestContext(request);
    const actor = `admin:${context.adminEmail}`;
    try {
      const response = await service.decideApproval({
        actor,
        operatorEmail: context.adminEmail,
        sessionId: context.sessionId,
        approvalId,
        decision,
        proof: parsedBody.data,
      });
      return reply.header("cache-control", "no-store").code(200).send(response);
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "quant.approval.decision_failed",
          decision,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Quant approval decision failed",
      );
      return sendStrategyError(reply, error);
    }
  };

  app.post(
    `${QUANT_APPROVALS_PATH}/:id/approve`,
    { bodyLimit: DECISION_BODY_LIMIT_BYTES },
    async (request, reply) => handleDecision(request, reply, "approve"),
  );

  app.post(
    `${QUANT_APPROVALS_PATH}/:id/deny`,
    { bodyLimit: DECISION_BODY_LIMIT_BYTES },
    async (request, reply) => handleDecision(request, reply, "deny"),
  );

  app.get(`${QUANT_BACKTESTS_PATH}/:id`, async (request, reply) => {
    const backtestId = parseId((request.params as { id?: string }).id);
    if (backtestId === null) {
      return sendError(reply, 400, "validation_error", "Backtest id must be a UUID.");
    }
    const context = getRequestContext(request);
    try {
      const backtest = await service.getBacktestView({
        operatorEmail: context.adminEmail,
        backtestId,
      });
      return reply
        .header("cache-control", "no-store")
        .code(200)
        .send({ backtest });
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "quant.backtest.get_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Quant backtest lookup failed",
      );
      return sendStrategyError(reply, error);
    }
  });
}
