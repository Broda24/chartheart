#!/usr/bin/env node
/**
 * Deterministic OpenAI-compatible AI fixture server for Compose smoke and
 * Playwright E2E tests. It is never used by the production app:
 * compose.yaml has no AI fixture service and the app only calls provider Base
 * URLs configured by the Admin. The test-only compose.e2e.yaml override starts
 * this service on the core network and publishes its control port on localhost.
 *
 * Supported provider-compatible endpoints (any prefix):
 *   GET  .../models
 *   POST .../chat/completions   (streaming SSE; non-stream JSON supported)
 *
 * Control endpoints (published on localhost only by compose.e2e.yaml):
 *   GET  /__fixture/state
 *   POST /__fixture/reset
 *   POST /__fixture/config   { chunkDelayMs?, chatMode?: "ok"|"error"|"unauthorized" }
 *
 * Tokens starting with "invalid-" receive HTTP 401. Request bodies and raw
 * Authorization header values are never stored or logged.
 */
import { createServer } from "node:http";
import process from "node:process";

const port = Number(process.env.PORT ?? "8080");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("invalid PORT for AI fixture server\n");
  process.exit(1);
}

const DEFAULT_CHUNK_DELAY_MS = Number(process.env.FIXTURE_CHUNK_DELAY_MS ?? "20");
const MAX_REQUESTS = 200;
const MAX_BODY_BYTES = 128 * 1024;

let config = {
  chunkDelayMs: Number.isInteger(DEFAULT_CHUNK_DELAY_MS) && DEFAULT_CHUNK_DELAY_MS >= 0
    ? Math.min(DEFAULT_CHUNK_DELAY_MS, 2_000)
    : 20,
  chatMode: "ok",
};
let requests = [];

function sendJson(response, status, body) {
  if (response.writableEnded || response.destroyed) {
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(text);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) {
    return {};
  }
  const parsed = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const error = new Error("body must be a JSON object");
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

function pathKind(pathname) {
  if (pathname.startsWith("/ollama/")) {
    return "ollama";
  }
  if (pathname.startsWith("/vllm/")) {
    return "vllm";
  }
  if (pathname.startsWith("/opencode/")) {
    return "opencode";
  }
  if (pathname.startsWith("/deepseek/")) {
    return "deepseek";
  }
  return "cloud";
}

function modelIdsForKind(kind) {
  switch (kind) {
    case "ollama":
      return ["chartheart-local-model", "chartheart-fail-model"];
    case "vllm":
      return ["chartheart-vllm-model"];
    case "opencode":
      return ["chartheart-opencode-model"];
    case "deepseek":
      return ["chartheart-deepseek-model"];
    default:
      return ["chartheart-cloud-model"];
  }
}

function bearerToken(request) {
  const header = request.headers.authorization;
  if (typeof header !== "string") {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match === null ? null : (match[1] ?? "");
}

function recordRequest(entry) {
  requests.push(entry);
  if (requests.length > MAX_REQUESTS) {
    requests = requests.slice(-MAX_REQUESTS);
  }
}

function lastUserMessageText(messages) {
  if (!Array.isArray(messages)) {
    return "";
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      typeof message !== "object" ||
      message === null ||
      message.role !== "user"
    ) {
      continue;
    }
    if (typeof message.content === "string") {
      return message.content;
    }
    if (Array.isArray(message.content)) {
      return message.content
        .map((part) =>
          typeof part === "object" &&
          part !== null &&
          part.type === "text" &&
          typeof part.text === "string"
            ? part.text
            : "",
        )
        .join("");
    }
  }
  return "";
}

function deterministicReply(model, messages) {
  const lastText = lastUserMessageText(messages).trim().slice(0, 200);
  return `Fixture ${model} reply: ${lastText}`;
}

function sseChunk(base, delta, finishReason, usage) {
  return `data: ${JSON.stringify({
    ...base,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  })}\n\n`;
}

async function delay(ms) {
  if (ms <= 0) {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleChatCompletions(request, response, pathname) {
  const kind = pathKind(pathname);
  let body;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    sendJson(response, error.statusCode ?? 400, {
      error: { message: error instanceof Error ? error.message : "invalid body" },
    });
    return;
  }
  const token = bearerToken(request);
  const authorizationPresent = token !== null && token.length > 0;
  const invalidToken = token !== null && token.startsWith("invalid-");
  const model = typeof body.model === "string" ? body.model : "unknown";
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const stream = body.stream !== false;
  let bodyText;
  try {
    bodyText = JSON.stringify(body) ?? "";
  } catch {
    bodyText = "";
  }
  const secretEcho =
    token !== null && token.length > 0 && bodyText.includes(token);
  recordRequest({
    method: "POST",
    path: pathname,
    pathKind: kind,
    model,
    stream,
    messageCount: messages.length,
    authorizationPresent,
    secretEcho,
  });

  if (config.chatMode === "unauthorized" || invalidToken) {
    sendJson(response, 401, { error: { message: "invalid api key" } });
    return;
  }
  if (kind === "cloud" && !authorizationPresent) {
    sendJson(response, 401, { error: { message: "missing api key" } });
    return;
  }
  if (config.chatMode === "error" || model.includes("fail")) {
    sendJson(response, 500, {
      error: { message: "deterministic fixture failure" },
    });
    return;
  }

  const reply = deterministicReply(model, messages);
  const base = {
    id: "chatcmpl-chartheart-fixture",
    object: "chat.completion.chunk",
    created: 1_790_000_000,
    model,
  };

  if (!stream) {
    sendJson(response, 200, {
      id: "chatcmpl-chartheart-fixture",
      object: "chat.completion",
      created: 1_790_000_000,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: reply },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 8,
        total_tokens: 20,
      },
    });
    return;
  }

  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  const write = (text) => {
    if (!response.writableEnded && !response.destroyed) {
      response.write(text);
    }
  };
  write(sseChunk(base, { role: "assistant", content: "" }, null));
  const splitAt = Math.max(1, Math.floor(reply.length / 2));
  const chunks = [reply.slice(0, splitAt), reply.slice(splitAt)];
  for (const delta of chunks) {
    await delay(config.chunkDelayMs);
    if (response.destroyed || response.writableEnded) {
      return;
    }
    write(sseChunk(base, { content: delta }, null));
  }
  await delay(config.chunkDelayMs);
  write(
    sseChunk(base, {}, "stop", {
      prompt_tokens: 12,
      completion_tokens: 8,
      total_tokens: 20,
    }),
  );
  write("data: [DONE]\n\n");
  if (!response.writableEnded) {
    response.end();
  }
}

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    if (request.method === "GET" && pathname === "/__fixture/state") {
      sendJson(response, 200, {
        config,
        requestCount: requests.length,
        requests,
      });
      return;
    }
    if (request.method === "POST" && pathname === "/__fixture/reset") {
      requests = [];
      config = {
        chunkDelayMs: Number.isInteger(DEFAULT_CHUNK_DELAY_MS) && DEFAULT_CHUNK_DELAY_MS >= 0
          ? Math.min(DEFAULT_CHUNK_DELAY_MS, 2_000)
          : 20,
        chatMode: "ok",
      };
      sendJson(response, 200, { ok: true, config });
      return;
    }
    if (request.method === "POST" && pathname === "/__fixture/config") {
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, error.statusCode ?? 400, {
          error: { message: "invalid config body" },
        });
        return;
      }
      if (
        body.chunkDelayMs !== undefined &&
        (!Number.isInteger(body.chunkDelayMs) ||
          body.chunkDelayMs < 0 ||
          body.chunkDelayMs > 2_000)
      ) {
        sendJson(response, 400, {
          error: { message: "chunkDelayMs must be an integer 0..2000" },
        });
        return;
      }
      if (
        body.chatMode !== undefined &&
        !["ok", "error", "unauthorized"].includes(body.chatMode)
      ) {
        sendJson(response, 400, {
          error: { message: "chatMode must be ok, error or unauthorized" },
        });
        return;
      }
      config = {
        chunkDelayMs:
          body.chunkDelayMs === undefined
            ? config.chunkDelayMs
            : body.chunkDelayMs,
        chatMode: body.chatMode === undefined ? config.chatMode : body.chatMode,
      };
      sendJson(response, 200, { ok: true, config });
      return;
    }
    if (request.method === "GET" && pathname.endsWith("/models")) {
      const kind = pathKind(pathname);
      const token = bearerToken(request);
      recordRequest({
        method: "GET",
        path: pathname,
        pathKind: kind,
        model: null,
        stream: false,
        messageCount: 0,
        authorizationPresent: token !== null && token.length > 0,
        secretEcho: false,
      });
      if (token !== null && token.startsWith("invalid-")) {
        sendJson(response, 401, { error: { message: "invalid api key" } });
        return;
      }
      const ids = modelIdsForKind(kind);
      sendJson(response, 200, {
        object: "list",
        data: ids.map((id) => ({ id, object: "model" })),
      });
      return;
    }
    if (request.method === "POST" && pathname.endsWith("/chat/completions")) {
      await handleChatCompletions(request, response, pathname);
      return;
    }
    sendJson(response, 404, { error: { message: "not found" } });
  })().catch((error) => {
    if (!response.headersSent) {
      sendJson(response, 500, {
        error: {
          message:
            error instanceof Error && error.statusCode === 413
              ? "body too large"
              : "fixture error",
        },
      });
    }
  });
});

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`AI fixture server listening on port ${port}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 2_000).unref();
  });
}
