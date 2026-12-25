import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const fixtureScript = fileURLToPath(
  new URL("../../../scripts/coinbase-fixture-server.mjs", import.meta.url),
);
const children: ChildProcess[] = [];
const HOUR_MS = 3_600_000;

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

interface FixtureBar {
  readonly timestampMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
}

interface FixtureChart {
  readonly symbol: string;
  readonly timeframe: string;
  readonly range: string;
  readonly venue: string;
  readonly source: string;
  readonly bars: readonly FixtureBar[];
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("deterministic Coinbase fixture server contract", () => {
  it("serves deterministic deep validated candle pages, products, fixture charts and live controls", async () => {
    const port = await startFixtureServer();
    const baseUrl = `http://127.0.0.1:${port}`;
    const chartResponse = await fetch(
      `${baseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h&range=1M`,
    );
    expect(chartResponse.status).toBe(200);
    const chart = (await chartResponse.json()) as FixtureChart;
    expect(chart.symbol).toBe("BTC-USD");
    expect(chart.timeframe).toBe("1h");
    expect(chart.range).toBe("1M");
    expect(chart.venue).toBe("Coinbase");
    expect(chart.source).toBe("coinbase");
    expect(chart.bars).toHaveLength(720);
    for (let index = 1; index < chart.bars.length; index += 1) {
      const previous = chart.bars[index - 1];
      const current = chart.bars[index];
      expect(previous).toBeDefined();
      expect(current).toBeDefined();
      if (previous !== undefined && current !== undefined) {
        expect(current.timestampMs - previous.timestampMs).toBe(HOUR_MS);
      }
    }
    expect(chart.bars[0]).toBeDefined();
    expect(chart.bars.at(-1)).toMatchObject({
      close: "96123.45",
      high: "96500.00",
      low: "94500.00",
    });

    const legacyCandlesResponse = await fetch(
      `${baseUrl}/products/BTC-USD/candles?granularity=3600`,
    );
    expect(legacyCandlesResponse.status).toBe(200);
    const legacyCandles = (await legacyCandlesResponse.json()) as Array<number[]>;
    expect(legacyCandles).toHaveLength(25);
    expect(legacyCandles[0]?.[0]).toBe(
      Math.floor(chart.bars.at(-1)!.timestampMs / 1_000),
    );
    expect(legacyCandles[0]?.[4]).toBeCloseTo(96123.45, 2);
    expect(legacyCandles.at(-1)?.[4]).toBeCloseTo(95000, 2);

    const latestOpenMs = chart.bars.at(-1)!.timestampMs;
    const pageStartMs = latestOpenMs - 350 * HOUR_MS;
    const firstPageResponse = await fetch(
      `${baseUrl}/products/BTC-USD/candles?granularity=3600&start=${encodeURIComponent(
        new Date(pageStartMs).toISOString(),
      )}&end=${encodeURIComponent(
        new Date(latestOpenMs + HOUR_MS).toISOString(),
      )}`,
    );
    expect(firstPageResponse.status).toBe(200);
    const firstPage = (await firstPageResponse.json()) as Array<number[]>;
    expect(firstPage).toHaveLength(300);
    expect(firstPage[0]?.[0]).toBe(Math.floor(latestOpenMs / 1_000));
    const oldestReturnedMs = (firstPage.at(-1)?.[0] ?? 0) * 1_000;
    expect(firstPage.every((row, index) =>
      index === 0 || (row[0] ?? 0) < (firstPage[index - 1]?.[0] ?? 0),
    )).toBe(true);
    const secondPageResponse = await fetch(
      `${baseUrl}/products/BTC-USD/candles?granularity=3600&start=${encodeURIComponent(
        new Date(pageStartMs).toISOString(),
      )}&end=${encodeURIComponent(
        new Date(oldestReturnedMs).toISOString(),
      )}`,
    );
    expect(secondPageResponse.status).toBe(200);
    const secondPage = (await secondPageResponse.json()) as Array<number[]>;
    expect(secondPage).toHaveLength(51);
    expect((secondPage[0]?.[0] ?? 0) * 1_000).toBe(
      oldestReturnedMs - HOUR_MS,
    );
    expect((secondPage.at(-1)?.[0] ?? 0) * 1_000).toBe(pageStartMs);

    const productsResponse = await fetch(`${baseUrl}/products`);
    expect(productsResponse.status).toBe(200);
    const products = (await productsResponse.json()) as Array<{
      id: string;
      quote_currency: string;
      quote_increment: string;
      status: string;
    }>;
    expect(products.map((entry) => entry.id)).toEqual([
      "BTC-USD",
      "ETH-USD",
      "SOL-USD",
      "XRP-USD",
      "LTC-USD",
      "LINK-USD",
    ]);
    expect(
      products.find((entry) => entry.id === "LINK-USD"),
    ).toMatchObject({
      quote_currency: "USD",
      quote_increment: "0.01",
      status: "online",
    });
    expect(
      products.find((entry) => entry.id === "XRP-USD")?.quote_increment,
    ).toBe("0.0001");
    const singleProduct = await fetch(`${baseUrl}/products/LTC-USD`);
    expect(singleProduct.status).toBe(200);
    expect(await singleProduct.json()).toMatchObject({
      id: "LTC-USD",
      display_name: "Litecoin",
    });

    // Live controls: tick the forming candle, then append a new bar.
    const tickResponse = await postJson(`${baseUrl}/__fixture/chart/tick`, {
      symbol: "BTC-USD",
      granularity: 3600,
      close: "97000.00",
    });
    expect(tickResponse.status).toBe(200);
    const tickedResponse = await fetch(
      `${baseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h&range=1M`,
    );
    const ticked = (await tickedResponse.json()) as FixtureChart;
    expect(ticked.bars.at(-1)?.timestampMs).toBe(latestOpenMs);
    expect(ticked.bars.at(-1)?.close).toBe("97000.00");
    expect(Number(ticked.bars.at(-1)?.high)).toBeGreaterThanOrEqual(97000);
    expect(ticked.bars).toHaveLength(720);

    const appendResponse = await postJson(`${baseUrl}/__fixture/chart/append`, {
      symbol: "BTC-USD",
      granularity: 3600,
    });
    expect(appendResponse.status).toBe(200);
    const appendedResponse = await fetch(
      `${baseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h&range=1M`,
    );
    const appended = (await appendedResponse.json()) as FixtureChart;
    expect(appended.bars.at(-1)?.timestampMs).toBe(latestOpenMs + HOUR_MS);
    expect(appended.bars.at(-2)?.timestampMs).toBe(latestOpenMs);
    expect(appended.bars.at(-2)?.close).toBe("97000.00");
    expect(appended.bars.at(-1)?.open).toBe("97000.00");
    expect(appended.bars).toHaveLength(720);

    const resetResponse = await postJson(`${baseUrl}/__fixture/reset`, {});
    expect(resetResponse.status).toBe(200);
    const resetChart = (await (
      await fetch(`${baseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h&range=1M`)
    ).json()) as FixtureChart;
    expect(resetChart.bars.at(-1)?.close).toBe("96123.45");

    const unsupported = await fetch(
      `${baseUrl}/__fixture/chart?symbol=DOGE-USD&timeframe=1h`,
    );
    expect(unsupported.status).toBe(404);
    const unsupportedCandles = await fetch(
      `${baseUrl}/products/DOGE-USD/candles?granularity=3600`,
    );
    expect(unsupportedCandles.status).toBe(404);
  });
});
