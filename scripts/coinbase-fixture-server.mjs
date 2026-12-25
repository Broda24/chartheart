#!/usr/bin/env node
/**
 * Deterministic Coinbase public spot-price fixture server for Compose smoke
 * and Playwright E2E tests. It is never used by the production app: the test
 * Compose override points the app only at this service inside the test stack.
 *
 * App-facing endpoint:
 *   GET /v2/prices/BTC-USD/spot
 *
 * Test-control endpoints (published on localhost only by compose.e2e.yaml):
 *   GET  /__fixture/state
 *   POST /__fixture/state   { mode?, amount?, base?, currency?, status? }
 *   POST /__fixture/reset
 */
import { createServer } from "node:http";
import process from "node:process";

const port = Number(process.env.PORT ?? "8080");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("invalid PORT for Coinbase fixture server\n");
  process.exit(1);
}

const DEFAULT_STATE = Object.freeze({
  mode: "valid",
  amount: "96123.45",
  base: "BTC",
  currency: "USD",
  status: 500,
});

let state = { ...DEFAULT_STATE };
let requestCount = 0;

function sendJson(response, status, body, headers = {}) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(text);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 16 * 1024) {
      throw new Error("body too large");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) {
    return {};
  }
  const parsed = JSON.parse(text);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error("body must be a JSON object");
  }
  return parsed;
}

function handleQuote(response) {
  requestCount += 1;
  switch (state.mode) {
    case "valid":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: state.base,
          currency: state.currency,
        },
      });
      return;
    case "http_error":
      sendJson(response, Number(state.status) || 500, {
        error: { message: "fixture provider failure" },
      });
      return;
    case "rate_limited":
      sendJson(
        response,
        429,
        { error: { message: "fixture rate limit" } },
        { "retry-after": "1" },
      );
      return;
    case "invalid_symbol":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: "ETH",
          currency: "EUR",
        },
      });
      return;
    case "invalid_amount":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: "BTC",
          currency: "USD",
        },
      });
      return;
    case "malformed_json":
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end("{not-valid-json");
      return;
    default:
      sendJson(response, 500, {
        error: { message: `unknown fixture mode: ${String(state.mode)}` },
      });
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://fixture.local");
  const handler = async () => {
    if (
      request.method === "GET" &&
      url.pathname === "/v2/prices/BTC-USD/spot"
    ) {
      handleQuote(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/__fixture/state") {
      sendJson(response, 200, { state, requestCount });
      return;
    }
    if (request.method === "POST" && url.pathname === "/__fixture/state") {
      try {
        const patch = await readJsonBody(request);
        const allowed = ["mode", "amount", "base", "currency", "status"];
        for (const key of Object.keys(patch)) {
          if (!allowed.includes(key)) {
            sendJson(response, 400, { error: "unsupported fixture field" });
            return;
          }
        }
        state = { ...state, ...patch };
        sendJson(response, 200, { state, requestCount });
      } catch (error) {
        sendJson(response, 400, {
          error: error instanceof Error ? error.message : "invalid body",
        });
      }
      return;
    }
    if (request.method === "POST" && url.pathname === "/__fixture/reset") {
      state = { ...DEFAULT_STATE };
      requestCount = 0;
      sendJson(response, 200, { state, requestCount });
      return;
    }
    sendJson(response, 404, { error: "not found" });
  };
  void handler().catch((error) => {
    if (!response.headersSent) {
      sendJson(response, 500, { error: "fixture internal error" });
    } else {
      response.end();
    }
    process.stderr.write(
      `coinbase fixture error: ${error instanceof Error ? error.name : "Error"}\n`,
    );
  });
});

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`coinbase fixture listening on ${String(port)}\n`);
});

function shutdown() {
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
