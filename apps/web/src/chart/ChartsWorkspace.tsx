import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { VelaWorkspace } from "@luxalgo/vela/workspace";
import type { ChartHistoryResponse } from "@chartheart/shared";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPrice,
  formatQuotePrice,
  formatUtcTimestamp,
} from "@chartheart/shared/display";
import { ApiError } from "../api";
import { fetchChartHistory } from "./chart-api";
import type { ChartTheme } from "./chart-theme";
import {
  ChartEmptyPanel,
  ChartErrorPanel,
  ChartLoadingPanel,
} from "./ChartStatePanel";
import { createChartHistoryProvider } from "./vela-provider";
import { chartheartVelaTheme } from "./vela-theme";

type ChartState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly snapshot: ChartHistoryResponse }
  | { readonly kind: "empty"; readonly snapshot: ChartHistoryResponse }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly dependency: string;
    };

type VelaState = "mounting" | "ready" | "error";

function errorDependency(error: unknown): { message: string; dependency: string } {
  if (error instanceof ApiError) {
    if (error.code === "network_error" || error.code === "invalid_response") {
      return {
        message: error.message,
        dependency: "Chartheart API and Coinbase market data bridge",
      };
    }
    if (error.code === "unauthenticated") {
      return {
        message: error.message,
        dependency: "Chartheart Admin session (sign in again)",
      };
    }
    return {
      message: error.message,
      dependency: "Coinbase provider via the Chartheart market data bridge",
    };
  }
  return {
    message: "Coinbase chart history request failed.",
    dependency: "Coinbase provider via the Chartheart market data bridge",
  };
}

function VelaWorkspaceSurface({
  initialSnapshot,
  snapshot,
  theme,
  onSnapshot,
}: {
  readonly initialSnapshot: ChartHistoryResponse;
  readonly snapshot: ChartHistoryResponse;
  readonly theme: ChartTheme;
  readonly onSnapshot: (next: ChartHistoryResponse) => void;
}): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<VelaWorkspace | null>(null);
  const themeRef = useRef(theme);
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const [surfaceState, setSurfaceState] = useState<VelaState>("mounting");
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    let disposed = false;
    let workspace: VelaWorkspace | null = null;
    let offLoadEnd: (() => void) | null = null;
    try {
      const provider = createChartHistoryProvider({
        initialSnapshot,
        onSnapshot: (next) => onSnapshotRef.current(next),
      });
      workspace = new VelaWorkspace(container, {
        layout: false,
        symbol: `coinbase:${initialSnapshot.symbol}`,
        timeframe: initialSnapshot.timeframe,
        bars: Math.max(initialSnapshot.bars.length, 25),
        live: true,
        theme: chartheartVelaTheme(themeRef.current),
        providers: { coinbase: () => provider },
        timeframes: [initialSnapshot.timeframe],
        persist: false,
        autofocus: false,
        layoutMode: "desktop",
        timezone: "Etc/UTC",
      });
      workspaceRef.current = workspace;
      const chart = workspace.chart;
      offLoadEnd = chart.on("load:end", (event) => {
        if (!disposed && event.bars > 0) {
          setSurfaceState("ready");
        }
      });
      void chart
        .ready()
        .then(() => {
          if (!disposed) {
            setSurfaceState("ready");
          }
        })
        .catch(() => {
          if (!disposed) {
            setSurfaceState("error");
            setFailure("The Vela chart workspace could not initialize.");
          }
        });
    } catch {
      setSurfaceState("error");
      setFailure("The Vela chart workspace could not initialize.");
    }
    return () => {
      disposed = true;
      offLoadEnd?.();
      workspaceRef.current = null;
      try {
        workspace?.destroy();
      } catch {
        // Vela cleanup is best-effort during route transitions.
      }
    };
  }, [initialSnapshot]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (workspace === null) {
      return;
    }
    try {
      workspace.setTheme(chartheartVelaTheme(theme));
    } catch {
      setSurfaceState("error");
      setFailure("The Vela chart theme could not be applied.");
    }
  }, [theme]);

  const latest = snapshot.bars[snapshot.bars.length - 1];
  return (
    <div
      className="charts-workspace"
      data-testid="chart-workspace"
      data-chart-state="ready"
      data-chart-theme={theme}
      data-vela-state={surfaceState}
      data-symbol={snapshot.symbol}
      data-timeframe={snapshot.timeframe}
      data-venue={snapshot.venue}
      data-source={snapshot.source}
      data-source-label={snapshot.sourceLabel}
      data-freshness={snapshot.freshness}
      data-delay-tier={snapshot.delayTier}
      data-bar-count={String(snapshot.bars.length)}
      data-last-price={latest?.close ?? ""}
      data-last-timestamp={
        latest === undefined ? "" : String(latest.timestampMs)
      }
      data-snapshot-id={snapshot.snapshotId ?? ""}
    >
      {latest === undefined ? null : (
        <div
          className="charts-legend"
          data-testid="chart-legend"
          role="status"
          aria-live="polite"
          aria-label={`${snapshot.symbol} chart legend`}
        >
          <div className="charts-legend-main">
            <span
              className="charts-legend-symbol mono"
              data-testid="chart-legend-symbol"
            >
              {snapshot.symbol}
            </span>
            <span className="charts-legend-name">{snapshot.name}</span>
            <span className="badge" data-testid="chart-legend-timeframe">
              {snapshot.timeframe}
            </span>
            <span className="badge" data-testid="chart-legend-venue">
              {snapshot.venue}
            </span>
            <span className="badge" data-testid="chart-legend-source">
              {snapshot.sourceLabel}
            </span>
            <span
              className={
                snapshot.freshness === "live"
                  ? "badge badge-up"
                  : "badge badge-warn"
              }
              data-testid="chart-legend-freshness"
              data-freshness={snapshot.freshness}
            >
              <span className="dot" aria-hidden="true" />
              {formatFreshnessLabel(snapshot.freshness)}
            </span>
            <span className="badge" data-testid="chart-legend-delay">
              {formatDelayTierLabel(snapshot.delayTier)}
            </span>
          </div>
          <div className="charts-legend-prices">
            <span
              className="charts-legend-price mono"
              data-testid="chart-legend-price"
              data-price={latest.close}
            >
              {formatQuotePrice(
                latest.close,
                snapshot.precision,
                snapshot.currency,
              )}
            </span>
            <span
              className="charts-legend-ohlc mono"
              data-testid="chart-legend-last-bar"
              data-open={latest.open}
              data-high={latest.high}
              data-low={latest.low}
              data-close={latest.close}
              data-timestamp={String(latest.timestampMs)}
            >
              O {formatPrice(latest.open, snapshot.precision, snapshot.currency)} ·
              H {formatPrice(latest.high, snapshot.precision, snapshot.currency)} ·
              L {formatPrice(latest.low, snapshot.precision, snapshot.currency)} ·
              C {formatPrice(latest.close, snapshot.precision, snapshot.currency)}
            </span>
            <span
              className="charts-legend-bars mono"
              data-testid="chart-legend-bars"
            >
              {snapshot.bars.length} bars
            </span>
            <span
              className="charts-legend-asof mono"
              data-testid="chart-legend-as-of"
            >
              {formatUtcTimestamp(latest.timestampMs)}
            </span>
          </div>
        </div>
      )}
      {snapshot.error === null ? null : (
        <p className="alert alert-warn charts-stale-note" role="alert">
          Coinbase refresh failed; showing cached validated bars labelled{" "}
          {formatFreshnessLabel(snapshot.freshness)} ({snapshot.error.message}).
        </p>
      )}
      {failure === null ? null : (
        <p
          className="alert alert-error"
          role="alert"
          data-testid="chart-vela-error"
        >
          {failure}
        </p>
      )}
      <div
        ref={containerRef}
        className="charts-vela-host"
        data-testid="vela-workspace"
        data-vela-state={failure === null ? surfaceState : "error"}
        data-theme={theme}
        aria-label={`Vela chart workspace for ${snapshot.symbol} ${snapshot.timeframe}`}
      />
      <footer className="charts-footer" data-testid="chart-attribution">
        <span data-testid="chart-data-attribution">
          Data: {snapshot.sourceLabel} · {snapshot.venue} venue ·{" "}
          {snapshot.symbol} · {snapshot.timeframe} ·{" "}
          {formatFreshnessLabel(snapshot.freshness)}
          {latest === undefined
            ? ""
            : ` · last bar ${formatUtcTimestamp(latest.timestampMs)}`}
        </span>
        <span>
          Charts by{" "}
          <a
            href="https://velacharts.dev"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="vela-attribution-link"
          >
            Vela™
          </a>{" "}
          · Apache-2.0 ·{" "}
          <a
            href="/third-party-notices.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="chart-notices-link"
          >
            License &amp; notices
          </a>
        </span>
      </footer>
    </div>
  );
}

export default function ChartsWorkspace({
  symbol,
  theme,
}: {
  readonly symbol: string;
  readonly theme: ChartTheme;
}): ReactElement {
  const [state, setState] = useState<ChartState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const [displaySnapshot, setDisplaySnapshot] =
    useState<ChartHistoryResponse | null>(null);
  const onSnapshot = useCallback((next: ChartHistoryResponse) => {
    setDisplaySnapshot(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    setDisplaySnapshot(null);
    void fetchChartHistory(symbol)
      .then((snapshot) => {
        if (cancelled) {
          return;
        }
        setDisplaySnapshot(snapshot);
        if (snapshot.status === "empty" || snapshot.bars.length === 0) {
          setState({ kind: "empty", snapshot });
        } else {
          setState({ kind: "ready", snapshot });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const detail = errorDependency(error);
        setState({
          kind: "error",
          message: detail.message,
          dependency: detail.dependency,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, reloadToken]);

  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  if (state.kind === "loading") {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="loading"
        data-symbol={symbol}
      >
        <ChartLoadingPanel symbol={symbol} />
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="error"
        data-symbol={symbol}
      >
        <ChartErrorPanel
          symbol={symbol}
          message={state.message}
          dependency={state.dependency}
          onRetry={retry}
        />
      </div>
    );
  }
  if (state.kind === "empty") {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="empty"
        data-symbol={symbol}
      >
        <ChartEmptyPanel
          symbol={state.snapshot.symbol}
          title={`No validated Coinbase bars for ${state.snapshot.symbol}`}
          message={`Coinbase returned no validated ${state.snapshot.timeframe} bars for ${state.snapshot.symbol}. The chart stays empty instead of showing placeholder candles.`}
          dependency="Coinbase market data provider (empty bar series)"
        />
      </div>
    );
  }
  const display = displaySnapshot ?? state.snapshot;
  return (
    <div className="charts-workspace-shell" data-testid="chart-workspace-ready-shell">
      <VelaWorkspaceSurface
        key={`${state.snapshot.symbol}:${state.snapshot.timeframe}`}
        initialSnapshot={state.snapshot}
        snapshot={display}
        theme={theme}
        onSnapshot={onSnapshot}
      />
    </div>
  );
}
