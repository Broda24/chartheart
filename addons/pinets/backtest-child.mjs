#!/usr/bin/env node
/**
 * Single-request backtest child for the isolated AGPL PineTS sandbox.
 * Reads one bounded spool request wrapper, runs the pinned engine and emits a
 * single contract result marker on stdout. Never logs request code or data.
 */
import { readFileSync, statSync } from "node:fs";
import process from "node:process";
import { BacktestEngineError, runBacktest } from "./engine.mjs";

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const RESULT_MARKER = "__CHARTHEART_RESULT__";

function cleanMessage(value) {
  return [...String(value ?? "Backtest failed.")]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? " " : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function emit(payload) {
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(payload)}\n`);
}

async function main() {
  const requestPath = process.argv[2];
  if (typeof requestPath !== "string" || requestPath.length === 0) {
    emit({
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId: "00000000-0000-4000-8000-000000000000",
      requestHash: "0".repeat(64),
      status: "failed",
      result: null,
      error: { code: "invalid_request", message: "Missing request path." },
    });
    return;
  }
  let wrapper;
  try {
    const stats = statSync(requestPath);
    if (stats.size > MAX_REQUEST_BYTES) {
      throw new BacktestEngineError("invalid_request", "Request file exceeded the size limit.");
    }
    wrapper = JSON.parse(readFileSync(requestPath, "utf8"));
  } catch (error) {
    const code =
      error instanceof BacktestEngineError ? error.code : "invalid_request";
    emit({
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId: "00000000-0000-4000-8000-000000000000",
      requestHash: "0".repeat(64),
      status: "failed",
      result: null,
      error: { code, message: cleanMessage(error instanceof Error ? error.message : "Invalid request.") },
    });
    return;
  }
  const backtestId =
    typeof wrapper?.backtestId === "string"
      ? wrapper.backtestId
      : "00000000-0000-4000-8000-000000000000";
  const requestHash =
    typeof wrapper?.requestHash === "string" ? wrapper.requestHash : "0".repeat(64);
  try {
    if (
      wrapper?.schemaVersion !== 1 ||
      wrapper?.kind !== "chartheart.backtest.request" ||
      wrapper?.request?.backtestId !== backtestId ||
      typeof wrapper?.requestHash !== "string"
    ) {
      throw new BacktestEngineError("invalid_request", "Spool request wrapper is invalid.");
    }
    const result = await runBacktest(wrapper.request, wrapper.requestHash);
    emit({
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId,
      requestHash,
      status: "succeeded",
      result,
      error: null,
    });
  } catch (error) {
    const code =
      error instanceof BacktestEngineError ? error.code : "engine_error";
    emit({
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId,
      requestHash,
      status: "failed",
      result: null,
      error: {
        code,
        message: cleanMessage(error instanceof Error ? error.message : "Backtest failed."),
      },
    });
  }
}

await main();
