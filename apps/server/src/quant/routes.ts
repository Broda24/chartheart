import type { FastifyInstance, FastifyReply } from "fastify";
import {
  QUANT_CHAT_PATH,
  QUANT_CHAT_THREADS_PATH,
  quantChatRequestSchema,
  type Logger,
} from "@chartheart/shared";
import { getRequestAdminEmail, getRequestContext } from "../auth.js";
import { SettingsHttpError } from "../settings.js";
import { QuantHttpError } from "./errors.js";
import type { QuantChatService } from "./service.js";

const QUANT_CHAT_BODY_LIMIT_BYTES = 96 * 1024;
const QUANT_STREAM_HEARTBEAT_MS = 15_000;

export interface QuantRoutesOptions {
  readonly service: QuantChatService;
  readonly logger: Logger;
}

function sendError(reply: FastifyReply, statusCode: number, code: string, message: string): FastifyReply {
  return reply.code(statusCode).send({
    error: {
      code,
      message,
    },
  });
}

function sendQuantError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof QuantHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  if (error instanceof SettingsHttpError) {
    return sendError(reply, error.statusCode, error.code, error.message);
  }
  throw error;
}

export function registerQuantRoutes(
  app: FastifyInstance,
  options: QuantRoutesOptions,
): void {
  const { service, logger } = options;

  app.get(QUANT_CHAT_PATH, async (request, reply) => {
    const operatorEmail = getRequestAdminEmail(request);
    const bootstrap = await service.getBootstrap(operatorEmail);
    return reply.code(200).send(bootstrap);
  });

  app.post(QUANT_CHAT_THREADS_PATH, async (request, reply) => {
    const operatorEmail = getRequestAdminEmail(request);
    const response = await service.createThread(
      operatorEmail,
      `admin:${operatorEmail}`,
    );
    return reply.code(201).send(response);
  });

  app.post(
    QUANT_CHAT_PATH,
    { bodyLimit: QUANT_CHAT_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const parsed = quantChatRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          "validation_error",
          "Request body must include a valid UIMessage, model selection and optional thread ID.",
        );
      }
      const operatorEmail = getRequestAdminEmail(request);
      const actor = `admin:${operatorEmail}`;
      const abortController = new AbortController();
      let result;
      try {
        result = await service.streamChat({
          actor,
          operatorEmail,
          sessionId: getRequestContext(request).sessionId,
          request: parsed.data,
          abortSignal: abortController.signal,
        });
      } catch (error) {
        return sendQuantError(reply, error);
      }

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-vercel-ai-ui-message-stream": "v1",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
      });
      raw.flushHeaders?.();

      let completed = false;
      let disconnected = false;
      const onDisconnect = (): void => {
        if (completed || disconnected) {
          return;
        }
        disconnected = true;
        abortController.abort();
      };
      const onRawClose = (): void => {
        if (!completed) {
          onDisconnect();
        }
      };
      request.raw.once("aborted", onDisconnect);
      raw.once("close", onRawClose);
      raw.once("error", onDisconnect);
      request.raw.socket?.once("close", onDisconnect);

      const heartbeat = setInterval(() => {
        if (!completed && !disconnected && !raw.writableEnded && !raw.destroyed) {
          try {
            raw.write(": keep-alive\n\n");
          } catch {
            onDisconnect();
          }
        }
      }, QUANT_STREAM_HEARTBEAT_MS);
      heartbeat.unref?.();

      const reader = result.stream.getReader();
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) {
            break;
          }
          if (!disconnected && !raw.writableEnded && !raw.destroyed) {
            try {
              raw.write(`data: ${JSON.stringify(next.value)}\n\n`);
            } catch {
              onDisconnect();
            }
          }
        }
        if (!disconnected && !raw.writableEnded && !raw.destroyed) {
          raw.write("data: [DONE]\n\n");
        }
      } catch (error) {
        logger.warn(
          {
            service: "app",
            event: "quant.chat.stream_error",
            errorName: error instanceof Error ? error.name : "Error",
            disconnected,
          },
          "Quant chat stream ended with an error",
        );
        if (!disconnected && !raw.writableEnded && !raw.destroyed) {
          try {
            raw.write(
              `data: ${JSON.stringify({
                type: "error",
                errorText:
                  "The Quant response stream failed before completion. Check the Chartheart API and provider status.",
              })}\n\n`,
            );
            raw.write("data: [DONE]\n\n");
          } catch {
            // The client connection is already gone.
          }
        }
      } finally {
        completed = true;
        clearInterval(heartbeat);
        request.raw.off("aborted", onDisconnect);
        raw.off("close", onRawClose);
        raw.off("error", onDisconnect);
        request.raw.socket?.off("close", onDisconnect);
        try {
          reader.releaseLock();
        } catch {
          // Reader release is best-effort after stream completion.
        }
        if (!raw.writableEnded && !raw.destroyed) {
          raw.end();
        }
      }
    },
  );
}
