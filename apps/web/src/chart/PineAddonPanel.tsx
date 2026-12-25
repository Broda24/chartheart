import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type {
  ChartHistoryTimeframe,
  ChartRangePreset,
} from "@chartheart/shared";
import type { ChartTheme } from "./chart-theme";
import {
  fetchPinetsAddonStatus,
  type PinetsAddonStatus,
} from "./pinets-addon";

type PanelLoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly status: PinetsAddonStatus }
  | { readonly kind: "error"; readonly message: string };

function buildPreviewUrl(
  status: PinetsAddonStatus,
  context: {
    readonly symbol: string;
    readonly timeframe: ChartHistoryTimeframe;
    readonly rangePreset: ChartRangePreset;
    readonly theme: ChartTheme;
  },
): string | null {
  if (!status.enabled || status.previewUrl === null) {
    return null;
  }
  const params = new URLSearchParams({
    symbol: context.symbol,
    timeframe: context.timeframe,
    range: context.rangePreset,
    theme: context.theme,
  });
  return `${status.previewUrl}?${params.toString()}`;
}

export interface PineAddonPanelProps {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
  readonly theme: ChartTheme;
}

export function PineAddonPanel({
  symbol,
  timeframe,
  rangePreset,
  theme,
}: PineAddonPanelProps): ReactElement {
  const [state, setState] = useState<PanelLoadState>({ kind: "loading" });
  const [optIn, setOptIn] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchPinetsAddonStatus()
      .then((status) => {
        if (!cancelled) {
          setState({ kind: "ready", status });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({
            kind: "error",
            message: "Add-on status unavailable; the preview stays disabled by default.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!optIn) {
      return;
    }
    const target = frameRef.current?.contentWindow;
    if (target === null || target === undefined) {
      return;
    }
    try {
      target.postMessage(
        { type: "chartheart:pinets-theme", theme },
        window.location.origin,
      );
    } catch {
      // The iframe may still be loading; its initial query carries the theme.
    }
  }, [theme, optIn]);

  const status = state.kind === "ready" ? state.status : null;
  const enabled = status !== null && status.enabled;
  const previewUrl =
    status === null
      ? null
      : buildPreviewUrl(status, { symbol, timeframe, rangePreset, theme });

  return (
    <section
      className="charts-pine-addon"
      data-testid="chart-pine-addon-panel"
      data-state={state.kind}
      data-enabled={String(enabled)}
      data-opt-in={String(optIn)}
      aria-label="Optional PineTS AGPL preview add-on"
    >
      <div className="charts-pine-addon-head">
        <span className="badge charts-pine-badge" data-testid="pinets-addon-label">
          PineTS preview · AGPL-3.0-only · opt-in
        </span>
        {state.kind === "loading" ? (
          <span className="small muted" role="status" data-testid="pinets-addon-loading">
            Checking add-on status…
          </span>
        ) : null}
        {state.kind === "error" ? (
          <span className="small muted" role="status" data-testid="pinets-addon-status-error">
            {state.message}
          </span>
        ) : null}
        {status !== null && !status.enabled ? (
          <span
            className="small muted"
            role="status"
            data-testid="pinets-addon-disabled"
          >
            Off by default — not configured. Enable the pinets Compose profile and
            CHARTHEART_PINETS_ADDON_URL to opt in.
          </span>
        ) : null}
        {enabled && status !== null ? (
          <>
            <label className="charts-pine-optin" htmlFor="pinets-addon-optin">
              <input
                id="pinets-addon-optin"
                type="checkbox"
                data-testid="pinets-addon-optin"
                checked={optIn}
                onChange={(event) => setOptIn(event.target.checked)}
              />
              Load AGPL Pine preview (opt-in)
            </label>
            {status.sourceUrl === null ? null : (
              <a
                href={status.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="pinets-addon-source-link"
              >
                Source
              </a>
            )}
            <a
              href="/pinets-addon/NOTICE"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="pinets-addon-notice-link"
            >
              NOTICE
            </a>
            {status.version === null ? null : (
              <span className="small muted" data-testid="pinets-addon-version">
                v{status.version}
              </span>
            )}
          </>
        ) : null}
      </div>
      {enabled && optIn && previewUrl !== null ? (
        <div className="charts-pine-preview">
          <div className="charts-pine-preview-head">
            <span className="small muted" data-testid="pinets-addon-preview-note">
              Preview only — not an authoritative backtest. Pine Script runs in a Web
              Worker without secrets or settings access.
            </span>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="pinets-addon-close"
              onClick={() => setOptIn(false)}
            >
              Close Pine preview
            </button>
          </div>
          <iframe
            key={`${symbol}:${timeframe}:${rangePreset}:${theme}`}
            ref={frameRef}
            title={`PineTS AGPL preview for ${symbol} ${timeframe} ${rangePreset}`}
            className="charts-pine-frame"
            data-testid="pinets-addon-iframe"
            data-worker-url={status?.workerUrl ?? ""}
            src={previewUrl}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer"
          />
        </div>
      ) : null}
    </section>
  );
}
