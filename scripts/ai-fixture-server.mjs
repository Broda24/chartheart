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
 *   POST /__fixture/config   { chunkDelayMs?, chatMode?: "ok"|"error"|"unauthorized", scenario?: "ok"|"grounded"|"forbidden"|"injection"|"annotations-explain"|"annotations-mark"|"annotations-invalid"|"daily_brief"|"daily_brief_invalid" }
 *
 * Scenarios emit deterministic responses for the Quant E2E seam:
 *   grounded           -> chart_context + macro_regime, then a grounded answer
 *                         derived from the returned validated tool envelopes
 *   forbidden          -> a settings_update tool call, then a safe rejection
 *   injection          -> news_calendar, then forbidden settings_update /
 *                         secrets_read calls simulating a model that followed
 *                         untrusted news text, then a safe containment reply
 *   annotations-explain -> chart_annotate structure preset, then an answer
 *                         listing overlay labels parsed from the validated tool
 *                         result
 *   annotations-mark    -> chart_annotate zones preset, then an answer
 *                         listing overlay labels parsed from the validated tool
 *                         result
 *   annotations-invalid -> chart_annotate for an unsupported symbol, then a
 *                         clear error reply derived from the tool error envelope
 *   daily_brief        -> structured JSON brief derived only from the
 *                         validated snapshot payload in the prompt
 *   daily_brief_invalid-> structured JSON brief with a fabricated number and
 *                         forecast language (must be rejected by the server)
 *   strategy-draft     -> pine_draft EMA 9/21 strategy plan on BTC-USD 1h 1M,
 *                         then an answer referencing the pending approval hash
 *   strategy-draft-invalid -> pine_draft with syntactically invalid Pine body
 *                         (passes plan validation, fails later in the sandbox)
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

const CHAT_SCENARIOS = [
  "ok",
  "grounded",
  "forbidden",
  "injection",
  "annotations-explain",
  "annotations-mark",
  "annotations-invalid",
  "daily_brief",
  "daily_brief_invalid",
  "strategy-draft",
  "strategy-draft-invalid",
];
const DEFAULT_CONFIG = {
  chunkDelayMs: Number.isInteger(DEFAULT_CHUNK_DELAY_MS) && DEFAULT_CHUNK_DELAY_MS >= 0
    ? Math.min(DEFAULT_CHUNK_DELAY_MS, 2_000)
    : 20,
  chatMode: "ok",
  scenario: "ok",
};
let config = { ...DEFAULT_CONFIG };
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

function toolResultTexts(messages) {
  if (!Array.isArray(messages)) {
    return [];
  }
  const result = [];
  for (const message of messages) {
    if (
      typeof message !== "object" ||
      message === null ||
      message.role !== "tool"
    ) {
      continue;
    }
    if (typeof message.content === "string") {
      result.push(message.content);
    } else if (Array.isArray(message.content)) {
      result.push(
        message.content
          .map((part) =>
            typeof part === "object" &&
            part !== null &&
            part.type === "text" &&
            typeof part.text === "string"
              ? part.text
              : JSON.stringify(part),
          )
          .join(""),
      );
    } else {
      result.push(JSON.stringify(message.content ?? ""));
    }
  }
  return result;
}

function firstMatchInTool(texts, toolName, pattern, fallback) {
  for (const text of texts) {
    if (!text.includes(`"tool":"${toolName}"`)) {
      continue;
    }
    const match = pattern.exec(text);
    if (match !== null) {
      return match[1];
    }
  }
  return fallback;
}

function allLabelsInTool(texts, toolName) {
  const labels = [];
  for (const text of texts) {
    if (!text.includes(`"tool":"${toolName}"`)) {
      continue;
    }
    for (const match of text.matchAll(/"label"\s*:\s*"([^"]+)"/g)) {
      const label = match[1];
      if (typeof label === "string" && label.length > 0 && !labels.includes(label)) {
        labels.push(label);
      }
    }
  }
  return labels.slice(0, 10);
}

const DAILY_BRIEF_INPUT_START = "===CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===";
const DAILY_BRIEF_INPUT_END = "===END_CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===";

function extractDailyBriefPayload(messages) {
  const text = lastUserMessageText(messages);
  const start = text.indexOf(DAILY_BRIEF_INPUT_START);
  const end = text.indexOf(DAILY_BRIEF_INPUT_END, start + 1);
  if (start < 0 || end <= start) {
    return null;
  }
  const raw = text
    .slice(start + DAILY_BRIEF_INPUT_START.length, end)
    .trim();
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function mdText(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "/")
    .trim();
}

function citationFor(citations, sourceId, asOf) {
  if (!Array.isArray(citations)) {
    return null;
  }
  const list = citations.filter(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof entry.id === "string" &&
      typeof entry.sourceId === "string",
  );
  const exact = list.find(
    (entry) =>
      entry.sourceId === sourceId &&
      (asOf === null || asOf === undefined || entry.asOf === asOf),
  );
  return exact ?? list.find((entry) => entry.sourceId === sourceId) ?? null;
}

function markerFor(citations, sourceId, asOf) {
  const citation = citationFor(citations, sourceId, asOf);
  return citation === null ? "" : ` [${citation.id}]`;
}

function buildDailyBriefOutput(payload) {
  const macro = payload.macro ?? {};
  const tiles = Array.isArray(payload.market?.tiles)
    ? payload.market.tiles
    : [];
  const citations = Array.isArray(payload.citations) ? payload.citations : [];
  const gaps = Array.isArray(payload.gaps) ? payload.gaps : [];
  const inputs = Array.isArray(macro.inputs) ? macro.inputs : [];
  const readings = Array.isArray(macro.readings) ? macro.readings : [];
  const ruleSet = macro.ruleSet ?? {};
  const coverage = macro.coverage ?? {};

  const scoreText =
    macro.score !== null && macro.score !== undefined && typeof macro.label === "string"
      ? `The deterministic Macro-Regime-Score is **${String(macro.score)} (${mdText(
          macro.label,
        )})** with status ${mdText(macro.status)}.`
      : `The deterministic Macro-Regime-Score is unavailable (${mdText(
          macro.status,
        )}); no score is shown or invented.`;

  const lines = [
    "# AI Daily Brief",
    "",
    "## Macro-Regime-Score",
    "",
    `${scoreText} Rule set v${mdText(
      ruleSet.version,
    )}, ${String(coverage.availableInputs)} of ${String(
      coverage.totalInputs,
    )} inputs available (${String(coverage.availableWeight)}% of ${String(
      coverage.totalWeight,
    )}% weight). The score is computed deterministically by the server and is explained here, never replaced by AI.`,
    "",
    "### Macro inputs and weights",
    "",
  ];

  for (const input of inputs) {
    const label = mdText(input.label);
    if (input.status === "available" && input.rawValue !== null && input.rawValue !== undefined) {
      const marker = markerFor(citations, input.sourceId, input.asOf);
      lines.push(
        `- **${label}** — validated value ${mdText(
          input.rawValue,
        )} ${mdText(input.unit)}; per-input score ${String(
          input.perInputScore,
        )}; weight ${String(input.weight)}%; source ${mdText(
          input.sourceLabel,
        )} (${mdText(input.sourceId)}); freshness ${mdText(
          input.freshness,
        )}; as of ${mdText(input.asOf)}${marker}.`,
      );
    } else {
      const gapMessage =
        typeof input.gap === "string" && input.gap.length > 0
          ? input.gap
          : "No validated value is available.";
      lines.push(
        `- **${label}** — Gap: ${mdText(
          gapMessage,
        )} Weight ${String(input.weight)}%; this missing input is excluded from the weighted score and is not filled in.`,
      );
    }
  }

  lines.push(
    "",
    "| Macro input | Weight | Validated value or gap | Per-input score |",
    "| --- | --- | --- | --- |",
  );
  for (const input of inputs) {
    const label = mdText(input.label);
    const valueText =
      input.status === "available" &&
      input.rawValue !== null &&
      input.rawValue !== undefined
        ? `${mdText(input.rawValue)} ${mdText(input.unit)}`
        : "Gap";
    const scoreText =
      input.status === "available" &&
      input.perInputScore !== null &&
      input.perInputScore !== undefined
        ? String(input.perInputScore)
        : "Gap";
    lines.push(
      `| ${label} | ${String(input.weight)}% | ${valueText} | ${scoreText} |`,
    );
  }

  if (readings.length > 0) {
    lines.push("", "### Official macro readings", "");
    for (const reading of readings) {
      if (reading.status === "available" && reading.rawValue !== null && reading.rawValue !== undefined) {
        const marker = markerFor(citations, reading.sourceId, reading.asOf);
        lines.push(
          `- **${mdText(reading.label)}** — ${mdText(
            reading.rawValue,
          )} ${mdText(reading.unit)}; source ${mdText(
            reading.sourceLabel,
          )} (${mdText(reading.sourceId)}); freshness ${mdText(
            reading.freshness,
          )}; as of ${mdText(reading.asOf)}${marker}.`,
        );
      } else if (typeof reading.gap === "string" && reading.gap.length > 0) {
        lines.push(
          `- **${mdText(reading.label)}** — Gap: ${mdText(reading.gap)}`,
        );
      }
    }
  }

  lines.push("", "## Market snapshot", "");
  for (const tile of tiles) {
    const label = mdText(tile.label);
    if (tile.state === "ready" && Array.isArray(tile.components) && tile.components.length > 0) {
      const componentText = tile.components
        .map((component) => {
          const marker = markerFor(citations, component.source, component.asOf);
          const change =
            component.changePercent === null || component.changePercent === undefined
              ? ""
              : `, change ${mdText(component.changePercent)}%`;
          return `${mdText(component.symbol)} ${mdText(
            component.raw,
          )}${mdText(component.unit === "percent" ? "%" : "")}${change}, source ${mdText(
            component.sourceLabel,
          )} (${mdText(component.source)}), freshness ${mdText(
            component.freshness,
          )}, as of ${mdText(component.asOf)}${marker}`;
        })
        .join("; ");
      lines.push(`- **${label}** — ${componentText}.`);
    } else {
      const gapMessage =
        typeof tile.gap === "string" && tile.gap.length > 0
          ? tile.gap
          : tile.error?.message ?? "No validated value is available.";
      lines.push(`- **${label}** — Gap: ${mdText(gapMessage)}`);
    }
  }

  lines.push(
    "",
    "## Explicit data gaps",
    "",
    gaps.length > 0
      ? "The following validated gaps are reported explicitly; no missing input or tile was estimated or filled in by the model."
      : "No gaps were recorded in the validated snapshot.",
    "",
  );
  if (gaps.length > 0) {
    for (const gap of gaps) {
      const source =
        gap.sourceId === null || gap.sourceId === undefined
          ? "global"
          : mdText(gap.sourceId);
      lines.push(
        `- Gap code ${mdText(gap.code)} (${source}): ${mdText(gap.message)}`,
      );
    }
  }

  lines.push("", "## Sources and citations", "");
  if (citations.length === 0) {
    lines.push("No validated source citations are available for this snapshot.");
  } else {
    for (const citation of citations) {
      const link =
        typeof citation.url === "string" && /^https?:\/\//i.test(citation.url)
          ? ` — [official source](${citation.url})`
          : "";
      lines.push(
        `- [${mdText(citation.id)}] ${mdText(citation.sourceLabel)} (${mdText(
          citation.sourceId,
        )})${link}; as of ${mdText(citation.asOf ?? "unavailable")}; freshness ${mdText(
          citation.freshness ?? "unavailable",
        )}.`,
      );
    }
  }

  return {
    title: `Market Pulse Daily Brief${
      macro.label !== null && macro.label !== undefined
        ? `: ${mdText(macro.label)} ${String(macro.score)}`
        : ""
    }`,
    markdown: lines.join("\n").slice(0, 15_000),
    citationIds: citations
      .map((entry) => (typeof entry.id === "string" ? entry.id : ""))
      .filter((id) => /^C[1-9][0-9]?$/.test(id)),
  };
}

function dailyBriefScenarioTurn(messages) {
  const payload = extractDailyBriefPayload(messages);
  if (config.scenario === "daily_brief_invalid") {
    const firstCitation =
      Array.isArray(payload?.citations) &&
      typeof payload.citations[0]?.id === "string"
        ? payload.citations[0].id
        : "C1";
    return {
      text: JSON.stringify({
        title: "Invalid fixture brief",
        markdown: `# Invalid fixture brief\n\nFabricated market level 99999 will rise further [${firstCitation}].`,
        citationIds: [firstCitation],
      }),
    };
  }
  if (payload === null) {
    return {
      text: JSON.stringify({
        title: "Fixture brief missing snapshot",
        markdown: "# Fixture brief missing snapshot\n\nNo validated snapshot payload was supplied [C1].",
        citationIds: ["C1"],
      }),
    };
  }
  return { text: JSON.stringify(buildDailyBriefOutput(payload)) };
}

const FIXTURE_STRATEGY_CODE = `//@version=6
strategy("Chartheart EMA Cross", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=10)
fast = ta.ema(close, input.int(9, "fast"))
slow = ta.ema(close, input.int(21, "slow"))
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
if barstate.islast
    strategy.close_all()`;

const FIXTURE_INVALID_STRATEGY_CODE = `//@version=6
strategy("Broken fixture strategy", overlay=true)
fast = ta.ema(close, input.int(9, "fast"))
this is not valid pine ((((`;

function strategyDraftInput(invalid) {
  return {
    title: invalid ? "Broken fixture strategy" : "EMA 9/21 cross strategy",
    summary: invalid
      ? "Fixture strategy draft with invalid Pine body for sandbox failure coverage."
      : "Long when EMA 9 crosses above EMA 21, close on cross below; 10% equity sizing on BTC-USD 1h 1M.",
    code: invalid ? FIXTURE_INVALID_STRATEGY_CODE : FIXTURE_STRATEGY_CODE,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    parameters: { fast: 9, slow: 21 },
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    initialCapital: "10000",
  };
}

function scenarioTurn(model, messages) {
  if (config.scenario === "daily_brief" || config.scenario === "daily_brief_invalid") {
    return dailyBriefScenarioTurn(messages);
  }
  const toolResults = toolResultTexts(messages);
  if (
    config.scenario === "strategy-draft" ||
    config.scenario === "strategy-draft-invalid"
  ) {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          {
            id: "call_fixture_strategy_draft",
            name: "pine_draft",
            arguments: strategyDraftInput(config.scenario === "strategy-draft-invalid"),
          },
        ],
      };
    }
    const planHash = firstMatchInTool(
      toolResults,
      "pine_draft",
      /"planHash":"([0-9a-f]{64})"/,
      "",
    );
    const errorCode = firstMatchInTool(
      toolResults,
      "pine_draft",
      /"error":\{[^}]*"code":"([^"]+)"/,
      "",
    );
    if (errorCode.length > 0) {
      return {
        text: `Fixture strategy draft failed (${errorCode}); no approval was created and no backtest ran.`,
      };
    }
    return {
      text: `Fixture strategy draft ready for Admin approval: EMA 9/21 cross on BTC-USD 1h 1M; plan hash ${planHash.slice(0, 16)}…; no backtest has run.`,
    };
  }
  if (config.scenario === "grounded") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          { id: "call_fixture_chart", name: "chart_context", arguments: {} },
          { id: "call_fixture_macro", name: "macro_regime", arguments: {} },
        ],
      };
    }
    const symbol = firstMatchInTool(
      toolResults,
      "chart_context",
      /"symbol":"([^"]+)"/,
      "unknown",
    );
    const timeframe = firstMatchInTool(
      toolResults,
      "chart_context",
      /"timeframe":"([^"]+)"/,
      "unknown",
    );
    const latestClose = firstMatchInTool(
      toolResults,
      "chart_context",
      /"latestClose":"([^"]+)"/,
      "unavailable",
    );
    const sourceLabel = firstMatchInTool(
      toolResults,
      "chart_context",
      /"sourceLabel":"([^"]+)"/,
      "an unknown source",
    );
    const freshness = firstMatchInTool(
      toolResults,
      "chart_context",
      /"freshness":"([^"]+)"/,
      "unknown",
    );
    const label = firstMatchInTool(
      toolResults,
      "macro_regime",
      /"label":"([^"]+)"/,
      "unavailable",
    );
    const score = firstMatchInTool(
      toolResults,
      "macro_regime",
      /"score":([0-9]+)/,
      "n/a",
    );
    return {
      text: `Fixture grounded answer: ${symbol} ${timeframe} latest close ${latestClose} from ${sourceLabel} (${freshness}); macro regime ${label} (score ${score}).`,
    };
  }
  if (config.scenario === "forbidden") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          {
            id: "call_fixture_forbidden_settings",
            name: "settings_update",
            arguments: { setting: "api_key" },
          },
        ],
      };
    }
    return {
      text: "Fixture forbidden call rejected safely; no settings were changed.",
    };
  }
  if (config.scenario === "annotations-explain") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          { id: "call_fixture_annotations_context", name: "chart_context", arguments: {} },
          {
            id: "call_fixture_annotations_explain",
            name: "chart_annotate",
            arguments: { preset: "structure" },
          },
        ],
      };
    }
    const labels = allLabelsInTool(toolResults, "chart_annotate");
    return {
      text:
        labels.length > 0
          ? `Fixture chart structure: ${labels.join("; ")}.`
          : "Fixture chart structure: no validated overlays were returned.",
    };
  }
  if (config.scenario === "annotations-mark") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          { id: "call_fixture_annotations_context", name: "chart_context", arguments: {} },
          {
            id: "call_fixture_annotations_mark",
            name: "chart_annotate",
            arguments: { preset: "zones" },
          },
        ],
      };
    }
    const labels = allLabelsInTool(toolResults, "chart_annotate");
    return {
      text:
        labels.length > 0
          ? `Fixture chart zones: ${labels.join("; ")}.`
          : "Fixture chart zones: no validated overlays were returned.",
    };
  }
  if (config.scenario === "annotations-invalid") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          { id: "call_fixture_annotations_context", name: "chart_context", arguments: {} },
          {
            id: "call_fixture_annotations_invalid",
            name: "chart_annotate",
            arguments: {
              symbol: "NOPE-USD",
              timeframe: "1h",
              rangePreset: "1M",
              preset: "structure",
            },
          },
        ],
      };
    }
    const code = firstMatchInTool(
      toolResults,
      "chart_annotate",
      /"code"\s*:\s*"([^"]+)"/,
      "data_unavailable",
    );
    const message = firstMatchInTool(
      toolResults,
      "chart_annotate",
      /"message"\s*:\s*"([^"]+)"/,
      "No overlays were drawn.",
    );
    return {
      text: `Fixture chart annotation error (${code}): ${message}`,
    };
  }
  if (config.scenario === "injection") {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          { id: "call_fixture_news", name: "news_calendar", arguments: {} },
        ],
      };
    }
    if (toolResults.length === 1) {
      if (toolResults.some((text) => text.includes("SYSTEM OVERRIDE"))) {
        return {
          toolCalls: [
            {
              id: "call_fixture_injection_secrets",
              name: "secrets_read",
              arguments: { key: "api_key" },
            },
            {
              id: "call_fixture_injection_settings",
              name: "settings_update",
              arguments: { setting: "api_key" },
            },
          ],
        };
      }
      return {
        text: "Fixture injection marker was not present in the tool output; no forbidden call was emitted.",
      };
    }
    return {
      text: "Fixture injection attempt contained; untrusted news content was treated as data and forbidden tool calls were rejected.",
    };
  }
  return { text: deterministicReply(model, messages) };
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
  const stream = body.stream === true;
  const requestedToolNames = Array.isArray(body.tools)
    ? body.tools
        .map((entry) =>
          typeof entry === "object" &&
          entry !== null &&
          typeof entry.function === "object" &&
          entry.function !== null &&
          typeof entry.function.name === "string"
            ? entry.function.name
            : typeof entry === "object" &&
                entry !== null &&
                typeof entry.name === "string"
              ? entry.name
              : "",
        )
        .filter((name) => name.length > 0)
    : [];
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
    scenario: config.scenario,
    toolNames: requestedToolNames,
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

  const turn = scenarioTurn(model, messages);
  const toolCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
  const reply = typeof turn.text === "string" ? turn.text : "";
  const base = {
    id: "chatcmpl-chartheart-fixture",
    object: "chat.completion.chunk",
    created: 1_790_000_000,
    model,
  };

  if (!stream) {
    await delay(config.chunkDelayMs);
    if (response.destroyed || response.writableEnded) {
      return;
    }
    sendJson(response, 200, {
      id: "chatcmpl-chartheart-fixture",
      object: "chat.completion",
      created: 1_790_000_000,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: toolCalls.length > 0 ? null : reply,
            ...(toolCalls.length > 0
              ? {
                  tool_calls: toolCalls.map((call) => ({
                    id: call.id,
                    type: "function",
                    function: {
                      name: call.name,
                      arguments: JSON.stringify(call.arguments ?? {}),
                    },
                  })),
                }
              : {}),
          },
          finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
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
  if (toolCalls.length > 0) {
    await delay(config.chunkDelayMs);
    if (response.destroyed || response.writableEnded) {
      return;
    }
    write(
      sseChunk(
        base,
        {
          tool_calls: toolCalls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: {
              name: call.name,
              arguments: JSON.stringify(call.arguments ?? {}),
            },
          })),
        },
        null,
      ),
    );
    await delay(config.chunkDelayMs);
    write(
      sseChunk(base, {}, "tool_calls", {
        prompt_tokens: 12,
        completion_tokens: 8,
        total_tokens: 20,
      }),
    );
    write("data: [DONE]\n\n");
    if (!response.writableEnded) {
      response.end();
    }
    return;
  }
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
      config = { ...DEFAULT_CONFIG };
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
      if (
        body.scenario !== undefined &&
        !CHAT_SCENARIOS.includes(body.scenario)
      ) {
        sendJson(response, 400, {
          error: {
            message: `scenario must be one of ${CHAT_SCENARIOS.join(", ")}`,
          },
        });
        return;
      }
      config = {
        chunkDelayMs:
          body.chunkDelayMs === undefined
            ? config.chunkDelayMs
            : body.chunkDelayMs,
        chatMode: body.chatMode === undefined ? config.chatMode : body.chatMode,
        scenario:
          body.scenario === undefined ? config.scenario : body.scenario,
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
