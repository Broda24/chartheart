import type {
  BacktestResult,
  QuantBacktestTrade,
  QuantChartContext,
} from "../quant/quant-types";

export const MAX_BACKTEST_CHART_TRADES = 120;
export const MAX_BACKTEST_CHART_MARKERS = MAX_BACKTEST_CHART_TRADES * 2;

export interface BacktestChartMarker {
  readonly key: string;
  readonly tradeId: string;
  readonly kind: "entry" | "exit";
  readonly side: "long" | "short";
  readonly type: "arrowmarkup" | "arrowmarkdown";
  readonly anchor: { readonly time: number; readonly price: number };
  readonly color: string;
  readonly label: string;
}

export interface BacktestMarkerTrade {
  readonly trade: QuantBacktestTrade;
  readonly entryMarker: BacktestChartMarker;
  readonly exitMarker: BacktestChartMarker;
}

export interface BacktestMarkerDocument {
  readonly resultId: string;
  readonly markers: readonly BacktestChartMarker[];
  readonly trades: readonly BacktestMarkerTrade[];
  readonly shownTrades: number;
  readonly totalTrades: number;
  readonly truncated: boolean;
}

export function backtestResultMatchesContext(
  result: BacktestResult,
  context: QuantChartContext,
): boolean {
  return (
    result.symbol === context.symbol &&
    result.timeframe === context.timeframe &&
    result.rangePreset === context.rangePreset
  );
}

function markerColor(side: "long" | "short"): string {
  return side === "long" ? "#26a69a" : "#ef5350";
}

function markerLabel(
  kind: "entry" | "exit",
  side: "long" | "short",
  price: string,
): string {
  const label = `SrvBT ${side} ${kind} ${price}`;
  return label.length <= 64 ? label : label.slice(0, 64);
}

function makeMarker(
  trade: QuantBacktestTrade,
  kind: "entry" | "exit",
): BacktestChartMarker {
  const isEntry = kind === "entry";
  const side = trade.side;
  const up =
    (isEntry && side === "long") || (!isEntry && side === "short");
  const price = isEntry ? trade.entryPrice : trade.exitPrice;
  const time = isEntry ? trade.entryTimestampMs : trade.exitTimestampMs;
  return {
    key: `${trade.id}:${kind}`,
    tradeId: trade.id,
    kind,
    side,
    type: up ? "arrowmarkup" : "arrowmarkdown",
    anchor: { time, price: Number(price) },
    color: markerColor(side),
    label: markerLabel(kind, side, price),
  };
}

export function buildBacktestChartMarkers(
  result: BacktestResult,
): BacktestMarkerDocument {
  const selectedTrades = result.trades.slice(0, MAX_BACKTEST_CHART_TRADES);
  const trades: BacktestMarkerTrade[] = selectedTrades.map((trade) => ({
    trade,
    entryMarker: makeMarker(trade, "entry"),
    exitMarker: makeMarker(trade, "exit"),
  }));
  const markers = trades.flatMap((entry) => [
    entry.entryMarker,
    entry.exitMarker,
  ]);
  return {
    resultId: result.backtestId,
    markers,
    trades,
    shownTrades: selectedTrades.length,
    totalTrades: result.trades.length,
    truncated: result.trades.length > selectedTrades.length,
  };
}
