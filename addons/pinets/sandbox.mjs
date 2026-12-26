#!/usr/bin/env node
/**
 * Spool-based execution supervisor for the isolated AGPL-3.0-only
 * `pinets-worker` backtest sandbox. Runs with no network interface, a
 * read-only root filesystem, only the shared spool volume and tmpfs writable.
 * It processes strictly one request at a time in a killable child process,
 * enforces the wall timeout and cancellation markers, validates output
 * bounds and writes atomic result files.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const SPOOL_DIRECTORIES = ["inbox", "running", "results", "cancel", "tmp"];
const RESULT_MARKER = "__CHARTHEART_RESULT__";
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const STALE_PRUNE_MS = 60 * 60 * 1_000;
const STALE_INBOX_MS = 15 * 60 * 1_000;

function safeUnlink(path) {
  try {
    unlinkSync(path);
  } catch {
    // Best-effort cleanup.
  }
}

function atomicWrite(targetPath, content) {
  const tempPath = join(
    dirname(targetPath),
    `.tmp-${process.pid.toString(36)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, targetPath);
}

function emitLog(logger, entry) {
  try {
    logger(JSON.stringify({ service: "pinets-sandbox", ...entry }));
  } catch {
    // Logging must never crash the sandbox.
  }
}

function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish() {
      signal?.removeEventListener("abort", finish);
      clearTimeout(timer);
      resolve();
    }
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export function createSandboxSupervisor(options = {}) {
  const spoolDir = options.spoolDir ?? process.env.SPOOL_DIR ?? "/spool";
  const timeoutMs = Math.max(
    50,
    options.timeoutMs ??
      Number.parseInt(process.env.CHARTHEART_SANDBOX_TIMEOUT_MS ?? "60000", 10),
  );
  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? 100);
  const childCommand = options.childCommand ?? process.execPath;
  const childScript =
    options.childScript ?? join(MODULE_DIR, "backtest-child.mjs");
  const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const logger = options.logger ?? ((line) => process.stdout.write(`${line}\n`));
  const dirs = {
    inbox: join(spoolDir, "inbox"),
    running: join(spoolDir, "running"),
    results: join(spoolDir, "results"),
    cancel: join(spoolDir, "cancel"),
    tmp: join(spoolDir, "tmp"),
  };
  let stopping = false;
  let activeChild = null;

  function ensureDirectories() {
    for (const directory of Object.values(dirs)) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
  }

  function pruneStale() {
    const now = Date.now();
    for (const [name, directory] of Object.entries(dirs)) {
      let entries;
      try {
        entries = readdirSync(directory);
      } catch {
        continue;
      }
      for (const entry of entries) {
        const path = join(directory, entry);
        try {
          const stats = statSync(path);
          const maxAge = name === "inbox" ? STALE_INBOX_MS : STALE_PRUNE_MS;
          if (!stats.isDirectory() && now - stats.mtimeMs > maxAge) {
            safeUnlink(path);
          }
        } catch {
          // Entry disappeared.
        }
      }
    }
  }

  function runChild(runningPath, cancelPath) {
    return new Promise((resolve) => {
      let stdout = "";
      let outputBytes = 0;
      let killedReason = null;
      let settled = false;
      const child = spawn(childCommand, [childScript, runningPath], {
        cwd: "/tmp",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          NODE_ENV: "production",
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: "/tmp",
          TMPDIR: "/tmp",
        },
      });
      activeChild = child;
      const finish = (outcome) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutTimer);
        clearInterval(cancelTimer);
        if (activeChild === child) {
          activeChild = null;
        }
        resolve(outcome);
      };
      const kill = (reason) => {
        if (killedReason === null) {
          killedReason = reason;
          try {
            child.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }
      };
      const timeoutTimer = setTimeout(() => kill("timeout"), timeoutMs);
      timeoutTimer.unref?.();
      const cancelTimer = setInterval(() => {
        if (existsSync(cancelPath)) {
          kill("cancelled");
        }
      }, 50);
      cancelTimer.unref?.();

      child.stdout.on("data", (chunk) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        outputBytes += buffer.length;
        if (outputBytes > maxOutputBytes) {
          kill("output_too_large");
          return;
        }
        stdout += buffer.toString("utf8");
      });
      child.stderr.on("data", () => {
        // Stderr is discarded: errors cross the contract via the result marker.
      });
      child.once("error", () => {
        finish({ kind: "error", code: "engine_error" });
      });
      child.once("close", () => {
        if (killedReason !== null) {
          finish({ kind: "killed", code: killedReason });
          return;
        }
        const markerIndex = stdout.lastIndexOf(RESULT_MARKER);
        if (markerIndex < 0) {
          finish({ kind: "error", code: "engine_error" });
          return;
        }
        const line = stdout.slice(markerIndex + RESULT_MARKER.length).split(/\r?\n/)[0] ?? "";
        try {
          const parsed = JSON.parse(line);
          finish({ kind: "result", value: parsed });
        } catch {
          finish({ kind: "error", code: "invalid_output" });
        }
      });
    });
  }

  async function processOne() {
    ensureDirectories();
    let entries;
    try {
      entries = readdirSync(dirs.inbox)
        .filter((name) => name.endsWith(".json") && !name.startsWith("."))
        .sort();
    } catch {
      return false;
    }
    const entry = entries[0];
    if (entry === undefined) {
      return false;
    }
    const id = entry.slice(0, -".json".length);
    const inboxPath = join(dirs.inbox, entry);
    const runningPath = join(dirs.running, entry);
    const resultPath = join(dirs.results, entry);
    const cancelPath = join(dirs.cancel, id);
    if (existsSync(cancelPath)) {
      safeUnlink(inboxPath);
      safeUnlink(cancelPath);
      return true;
    }
    try {
      renameSync(inboxPath, runningPath);
    } catch {
      return false;
    }
    let backtestId = id;
    let requestHash = null;
    let requestValid = false;
    try {
      const stats = statSync(runningPath);
      if (stats.size > 4 * 1024 * 1024) {
        throw new Error("request_too_large");
      }
      const wrapper = JSON.parse(readFileSync(runningPath, "utf8"));
      if (
        typeof wrapper?.backtestId === "string" &&
        typeof wrapper?.requestHash === "string"
      ) {
        backtestId = wrapper.backtestId;
        requestHash = wrapper.requestHash;
        requestValid = true;
      }
      if (wrapper?.schemaVersion !== 1 || wrapper?.kind !== "chartheart.backtest.request") {
        requestValid = false;
      }
    } catch {
      requestValid = false;
    }
    if (!requestValid || requestHash === null) {
      const failed = {
        schemaVersion: 1,
        kind: "chartheart.backtest.result",
        backtestId,
        requestHash: requestHash ?? "0".repeat(64),
        status: "failed",
        result: null,
        error: { code: "invalid_request", message: "Spool request was invalid or too large." },
      };
      atomicWrite(resultPath, JSON.stringify(failed));
      safeUnlink(runningPath);
      safeUnlink(cancelPath);
      return true;
    }
    emitLog(logger, { event: "backtest.started", backtestId });
    const outcome = await runChild(runningPath, cancelPath);
    let result;
    if (outcome.kind === "result") {
      const value = outcome.value;
      if (
        value?.kind === "chartheart.backtest.result" &&
        value?.schemaVersion === 1 &&
        value?.backtestId === backtestId &&
        value?.requestHash === requestHash
      ) {
        result = value;
      } else {
        result = {
          schemaVersion: 1,
          kind: "chartheart.backtest.result",
          backtestId,
          requestHash,
          status: "failed",
          result: null,
          error: { code: "invalid_output", message: "Backtest child returned an invalid result." },
        };
      }
    } else if (outcome.kind === "killed") {
      result = {
        schemaVersion: 1,
        kind: "chartheart.backtest.result",
        backtestId,
        requestHash,
        status: "failed",
        result: null,
        error: {
          code: outcome.code,
          message:
            outcome.code === "timeout"
              ? `Backtest exceeded the ${String(timeoutMs)} ms sandbox timeout and was killed.`
              : outcome.code === "cancelled"
                ? "Backtest was cancelled."
                : "Backtest output exceeded the size limit.",
        },
      };
    } else {
      result = {
        schemaVersion: 1,
        kind: "chartheart.backtest.result",
        backtestId,
        requestHash,
        status: "failed",
        result: null,
        error: { code: outcome.code ?? "engine_error", message: "Backtest child failed." },
      };
    }
    atomicWrite(resultPath, JSON.stringify(result));
    safeUnlink(runningPath);
    safeUnlink(cancelPath);
    emitLog(logger, {
      event: "backtest.finished",
      backtestId,
      status: result.status,
      errorCode: result.error?.code ?? null,
    });
    return true;
  }

  return {
    spoolDir,
    timeoutMs,
    ensureDirectories,
    pruneStale,
    processOne,
    async runLoop(signal) {
      ensureDirectories();
      emitLog(logger, {
        event: "sandbox.ready",
        mode: "spool",
        timeoutMs,
        concurrency: 1,
      });
      let lastPrune = 0;
      while (!stopping && signal?.aborted !== true) {
        let processed = false;
        try {
          if (Date.now() - lastPrune > 60_000) {
            pruneStale();
            lastPrune = Date.now();
          }
          processed = await processOne();
        } catch (error) {
          emitLog(logger, {
            event: "sandbox.error",
            errorName: error instanceof Error ? error.name : "Error",
          });
        }
        if (!processed) {
          await wait(pollIntervalMs, signal);
        }
      }
    },
    stop() {
      stopping = true;
      if (activeChild !== null) {
        try {
          activeChild.kill("SIGKILL");
        } catch {
          // Child already exited.
        }
      }
    },
  };
}

async function main() {
  const supervisor = createSandboxSupervisor();
  const controller = new AbortController();
  const shutdown = (signal) => {
    emitLog((line) => process.stdout.write(`${line}\n`), {
      event: "sandbox.shutdown",
      signal,
    });
    controller.abort();
    supervisor.stop();
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  await supervisor.runLoop(controller.signal);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
