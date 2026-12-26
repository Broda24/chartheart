import { ApiError, parseApiErrorResponse, requestJson } from "../api";
import {
  parseQuantApproval,
  parseQuantBacktest,
  parseQuantChatBootstrap,
  parseQuantSseData,
  parseQuantThreadCreateResponse,
  type QuantApproval,
  type QuantBacktest,
  type QuantChatBootstrap,
  type QuantChartContext,
  type QuantModelSelection,
  type QuantStreamChunk,
  type QuantThread,
} from "./quant-types";

export interface QuantUserMessageRequest {
  readonly id: string;
  readonly role: "user";
  readonly parts: readonly [{ readonly type: "text"; readonly text: string }];
}

export async function fetchQuantChat(): Promise<QuantChatBootstrap> {
  const body = await requestJson("/api/quant/chat", { method: "GET" });
  const bootstrap = parseQuantChatBootstrap(body);
  if (bootstrap === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected Quant chat response.",
    );
  }
  return bootstrap;
}

export async function createQuantThread(
  csrfToken: string,
): Promise<QuantThread> {
  const body = await requestJson("/api/quant/chat/threads", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify({}),
  });
  const parsed = parseQuantThreadCreateResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected Quant thread response.",
    );
  }
  return parsed.thread;
}

export interface QuantStreamRequest {
  readonly csrfToken: string;
  readonly threadId: string | null;
  readonly message: QuantUserMessageRequest;
  readonly selection: QuantModelSelection;
  readonly chartContext?: QuantChartContext;
  readonly signal?: AbortSignal;
  readonly onChunk: (chunk: QuantStreamChunk) => void;
}

export async function streamQuantChat(
  request: QuantStreamRequest,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/quant/chat", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        accept: "text/event-stream",
        "content-type": "application/json",
        "x-csrf-token": request.csrfToken,
      },
      body: JSON.stringify({
        ...(request.threadId === null ? {} : { threadId: request.threadId }),
        message: request.message,
        selection: request.selection,
        ...(request.chartContext === undefined
          ? {}
          : { chartContext: request.chartContext }),
      }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    ) {
      throw error;
    }
    throw new ApiError(
      0,
      "network_error",
      "Cannot reach the Chartheart API. Check that the app service is running, then try again.",
    );
  }
  if (!response.ok) {
    throw await parseApiErrorResponse(response);
  }
  const stream = response.body;
  if (stream === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an empty Quant stream.",
    );
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawTerminal = false;
  const processFrame = (frame: string): boolean => {
    const parsed = parseQuantSseData(frame);
    if (parsed === "done") {
      sawTerminal = true;
      return true;
    }
    if (parsed !== null) {
      if (
        parsed.type === "finish" ||
        parsed.type === "error" ||
        parsed.type === "abort"
      ) {
        sawTerminal = true;
      }
      request.onChunk(parsed);
    }
    return false;
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.indexOf("\n\n");
      while (separator !== -1) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        if (processFrame(frame)) {
          return;
        }
        separator = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      processFrame(buffer);
    }
    if (!sawTerminal) {
      throw new ApiError(
        0,
        "stream_interrupted",
        "The Quant stream ended before completion. The partial answer may still be persisted; reload to check.",
      );
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Stream reader release is best-effort.
    }
  }
}

export interface QuantApprovalProof {
  readonly planHash: string;
  readonly argsHash: string;
  readonly runId: string;
  readonly toolCallId: string;
}

export interface QuantApprovalDecisionResponse {
  readonly approval: QuantApproval;
  readonly backtest: QuantBacktest | null;
}

export async function decideQuantApproval(
  csrfToken: string,
  approvalId: string,
  decision: "approve" | "deny",
  proof: QuantApprovalProof,
): Promise<QuantApprovalDecisionResponse> {
  const body = await requestJson(
    `/api/quant/approvals/${encodeURIComponent(approvalId)}/${decision}`,
    {
      method: "POST",
      headers: { "x-csrf-token": csrfToken },
      body: JSON.stringify(proof),
    },
  );
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const approval = parseQuantApproval(record.approval);
    const backtest =
      record.backtest === null || record.backtest === undefined
        ? null
        : parseQuantBacktest(record.backtest);
    if (
      approval !== null &&
      (record.backtest === null ||
        record.backtest === undefined ||
        backtest !== null)
    ) {
      return { approval, backtest };
    }
  }
  throw new ApiError(
    0,
    "invalid_response",
    "The Chartheart API returned an unexpected approval response.",
  );
}

export async function fetchQuantApproval(
  approvalId: string,
): Promise<QuantApprovalDecisionResponse> {
  const body = await requestJson(
    `/api/quant/approvals/${encodeURIComponent(approvalId)}`,
    { method: "GET" },
  );
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const approval = parseQuantApproval(record.approval);
    const backtest =
      record.backtest === null || record.backtest === undefined
        ? null
        : parseQuantBacktest(record.backtest);
    if (
      approval !== null &&
      (record.backtest === null ||
        record.backtest === undefined ||
        backtest !== null)
    ) {
      return { approval, backtest };
    }
  }
  throw new ApiError(
    0,
    "invalid_response",
    "The Chartheart API returned an unexpected approval response.",
  );
}

export async function fetchQuantBacktest(
  backtestId: string,
): Promise<QuantBacktest> {
  const body = await requestJson(
    `/api/quant/backtests/${encodeURIComponent(backtestId)}`,
    { method: "GET" },
  );
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const backtest = parseQuantBacktest(record.backtest);
    if (backtest !== null) {
      return backtest;
    }
  }
  throw new ApiError(
    0,
    "invalid_response",
    "The Chartheart API returned an unexpected backtest response.",
  );
}
