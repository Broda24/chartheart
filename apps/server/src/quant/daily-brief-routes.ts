import type { FastifyInstance, FastifyReply } from "fastify";
import {
  DAILY_BRIEF_GENERATE_PATH,
  DAILY_BRIEF_PATH,
  dailyBriefGenerateRequestSchema,
  type Logger,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "../auth.js";
import { SettingsHttpError } from "../settings.js";
import { QuantHttpError } from "./errors.js";
import type { QuantDailyBriefService } from "./daily-brief-service.js";

const DAILY_BRIEF_BODY_LIMIT_BYTES = 8 * 1024;

export interface QuantDailyBriefRoutesOptions {
  readonly service: QuantDailyBriefService;
  readonly logger: Logger;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({
    error: { code, message },
  });
}

function sendBriefError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof QuantHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  if (error instanceof SettingsHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  throw error;
}

export function registerQuantDailyBriefRoutes(
  app: FastifyInstance,
  options: QuantDailyBriefRoutesOptions,
): void {
  const { service, logger } = options;

  app.get(DAILY_BRIEF_PATH, async (_request, reply) => {
    try {
      const response = await service.getCurrent();
      return reply.code(200).send(response);
    } catch (error) {
      logger.warn(
        {
          service: "app",
          event: "quant.daily_brief.get_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "AI Daily Brief current state failed",
      );
      return sendBriefError(reply, error);
    }
  });

  app.post(
    DAILY_BRIEF_GENERATE_PATH,
    { bodyLimit: DAILY_BRIEF_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const parsed = dailyBriefGenerateRequestSchema.safeParse(
        request.body === undefined || request.body === null
          ? {}
          : request.body,
      );
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          "validation_error",
          "Request body must be a valid Daily Brief action and optional model selection.",
        );
      }
      const operatorEmail = getRequestAdminEmail(request);
      const actor = `admin:${operatorEmail}`;
      try {
        const response = await service.generateBrief({
          actor,
          request: parsed.data,
        });
        return reply.code(200).send(response);
      } catch (error) {
        return sendBriefError(reply, error);
      }
    },
  );
}
