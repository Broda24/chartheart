import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const fixtureScript = fileURLToPath(
  new URL("../../../scripts/coinbase-fixture-server.mjs", import.meta.url),
);
const children: ChildProcess[] = [];

afterEach(() => {
  while (children.length > 0) {
    const child = children.pop();
    if (child !== undefined && child.exitCode === null) {
      child.kill("SIGTERM");
    }
  }
});

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        server.close();
        reject(new Error("Could not allocate a fixture port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function startFixtureServer(): Promise<number> {
  const port = await findFreePort();
  const child = spawn(process.execPath, [fixtureScript], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`coinbase fixture did not start: ${output}`));
    }, 5_000);
    child.stdout?.on("data", (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.includes("coinbase fixture listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`coinbase fixture exited early with code ${String(code)}`));
    });
  });
  return port;
}

describe("deterministic Coinbase fixture server contract", () => {
  it("serves deterministic validated candle bars and fixture chart expectations", async () => {
    const port = await startFixtureServer();
    const baseUrl = `http://127.0.0.1:${port}`;
    const chartResponse = await fetch(
      `${baseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h`,
    );
    expect(chartResponse.status).toBe(200);
    const chart = (await chartResponse.json()) as {
      symbol: string;
      timeframe: string;
      venue: string;
      source: string;
      bars: Array<{
        timestampMs: number;
        open: string;
        high: string;
        low: string;
        close: string;
        volume: string;
      }>;
    };
    expect(chart.symbol).toBe("BTC-USD");
    expect(chart.timeframe).toBe("1h");
    expect(chart.venue).toBe("Coinbase");
    expect(chart.source).toBe("coinbase");
    expect(chart.bars).toHaveLength(25);
    expect(chart.bars[0]).toMatchObject({
      open: "95000.00",
      close: "95000.00",
      low: "94500.00",
      volume: "100",
    });
    expect(chart.bars.at(-1)).toMatchObject({
      open: "96076.64",
      high: "96500.00",
      low: "96076.64",
      close: "96123.45",
      volume: "124",
    });

    const candlesResponse = await fetch(
      `${baseUrl}/products/BTC-USD/candles?granularity=3600`,
    );
    expect(candlesResponse.status).toBe(200);
    const candles = (await candlesResponse.json()) as Array<number[]>;
    expect(candles).toHaveLength(25);
    expect(candles[0]?.[0]).toBe(Math.floor(chart.bars.at(-1)!.timestampMs / 1_000));
    expect(candles[0]?.[4]).toBeCloseTo(96123.45, 2);
    expect(candles.at(-1)?.[4]).toBeCloseTo(95000, 2);

    const unsupported = await fetch(
      `${baseUrl}/__fixture/chart?symbol=DOGE-USD&timeframe=1h`,
    );
    expect(unsupported.status).toBe(404);
  });
});
