import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PineAddonPanel } from "../src/chart/PineAddonPanel";
import { parsePinetsAddonStatus } from "../src/chart/pinets-addon";

const disabledStatus = {
  status: "disabled",
  enabled: false,
  addon: "pinets",
  license: "AGPL-3.0-only",
  engine: "PineWorkerEngine",
  workerMode: "self-hosted",
  previewOnly: true,
  previewUrl: null,
  workerUrl: null,
  sourceUrl: null,
  version: null,
  message: "off by default",
} as const;

const enabledStatus = {
  ...disabledStatus,
  status: "enabled",
  enabled: true,
  previewUrl: "/pinets-addon/index.html",
  workerUrl: "/pinets-addon/pine-worker.js",
  sourceUrl: "https://github.com/Broda24/chartheart/tree/v0.3.0/addons/pinets",
  version: "0.3.0",
} as const;

describe("optional PineTS add-on status parser and panel", () => {
  it("parses disabled-by-default and enabled AGPL status payloads strictly", () => {
    expect(parsePinetsAddonStatus(disabledStatus)).toEqual(disabledStatus);
    expect(parsePinetsAddonStatus(enabledStatus)).toEqual(enabledStatus);

    expect(parsePinetsAddonStatus(null)).toBeNull();
    expect(parsePinetsAddonStatus({ ...enabledStatus, license: "MIT" })).toBeNull();
    expect(
      parsePinetsAddonStatus({ ...enabledStatus, previewUrl: "https://evil.invalid/" }),
    ).toBeNull();
    expect(
      parsePinetsAddonStatus({ ...disabledStatus, enabled: true }),
    ).toBeNull();
    expect(
      parsePinetsAddonStatus({ ...enabledStatus, workerMode: undefined }),
    ).toBeNull();
  });

  it("renders the clearly labelled AGPL opt-in panel without loading an iframe by default", () => {
    const html = renderToStaticMarkup(
      <PineAddonPanel
        symbol="BTC-USD"
        timeframe="1h"
        rangePreset="1M"
        theme="dark"
      />,
    );
    expect(html).toContain('data-testid="chart-pine-addon-panel"');
    expect(html).toContain('data-state="loading"');
    expect(html).toContain('data-enabled="false"');
    expect(html).toContain('data-opt-in="false"');
    expect(html).toContain("PineTS preview · AGPL-3.0-only · opt-in");
    expect(html).not.toContain('data-testid="pinets-addon-iframe"');
    expect(html).not.toContain("Load AGPL Pine preview");
  });
});
