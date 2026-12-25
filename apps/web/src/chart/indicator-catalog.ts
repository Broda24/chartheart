import type { ChartWorkspaceIndicatorType } from "@chartheart/shared";
import type { InputSchema } from "@luxalgo/vela";

export interface ChartIndicatorCatalogEntry {
  readonly type: ChartWorkspaceIndicatorType;
  readonly label: string;
  readonly shortLabel: string;
  readonly overlay: boolean;
}

export const CHART_INDICATOR_CATALOG: readonly ChartIndicatorCatalogEntry[] = [
  {
    type: "sma",
    label: "Simple Moving Average (SMA)",
    shortLabel: "SMA",
    overlay: true,
  },
  {
    type: "ema",
    label: "Exponential Moving Average (EMA)",
    shortLabel: "EMA",
    overlay: true,
  },
  {
    type: "moving-average",
    label: "Moving Average",
    shortLabel: "MA",
    overlay: true,
  },
  {
    type: "bollinger-bands",
    label: "Bollinger Bands",
    shortLabel: "BB",
    overlay: true,
  },
  {
    type: "vwap",
    label: "Volume Weighted Average Price (VWAP)",
    shortLabel: "VWAP",
    overlay: true,
  },
  {
    type: "rsi",
    label: "Relative Strength Index (RSI)",
    shortLabel: "RSI",
    overlay: false,
  },
  {
    type: "macd",
    label: "MACD",
    shortLabel: "MACD",
    overlay: false,
  },
  {
    type: "stochastic",
    label: "Stochastic",
    shortLabel: "Stoch",
    overlay: false,
  },
  {
    type: "average-true-range",
    label: "Average True Range (ATR)",
    shortLabel: "ATR",
    overlay: false,
  },
  {
    type: "momentum",
    label: "Momentum",
    shortLabel: "Mom",
    overlay: false,
  },
  {
    type: "williams-percent-r",
    label: "Williams %R",
    shortLabel: "%R",
    overlay: false,
  },
  {
    type: "supertrend",
    label: "SuperTrend",
    shortLabel: "SuperTrend",
    overlay: true,
  },
  {
    type: "keltner-channels",
    label: "Keltner Channels",
    shortLabel: "KC",
    overlay: true,
  },
  {
    type: "donchian-channels",
    label: "Donchian Channels",
    shortLabel: "DC",
    overlay: true,
  },
];

const CATALOG_BY_TYPE = new Map(
  CHART_INDICATOR_CATALOG.map((entry) => [entry.type, entry]),
);

export function isChartWorkspaceIndicatorType(
  value: string,
): value is ChartWorkspaceIndicatorType {
  return CATALOG_BY_TYPE.has(value as ChartWorkspaceIndicatorType);
}

export function indicatorCatalogEntry(
  type: ChartWorkspaceIndicatorType,
): ChartIndicatorCatalogEntry {
  const entry = CATALOG_BY_TYPE.get(type);
  if (entry === undefined) {
    return {
      type,
      label: type,
      shortLabel: type,
      overlay: false,
    };
  }
  return entry;
}

export function indicatorTypeLabel(type: string): string {
  return (
    CATALOG_BY_TYPE.get(type as ChartWorkspaceIndicatorType)?.label ?? type
  );
}

const SOURCE_OPTIONS = [
  "Close",
  "Open",
  "High",
  "Low",
  "HL2",
  "HLC3",
  "OHLC4",
  "HLCC4",
] as const;

function numberInput(
  key: string,
  title: string,
  defval: number,
  type: "int" | "float" = "int",
  min = 0,
  max = 5_000,
  step = type === "int" ? 1 : 0.1,
): InputSchema {
  return {
    key,
    title,
    type,
    defval,
    min,
    max,
    step,
    group: "Settings",
  };
}

function sourceInput(defval = "Close"): InputSchema {
  return {
    key: "source",
    title: "Source",
    type: "string",
    defval,
    options: [...SOURCE_OPTIONS],
    group: "Settings",
  };
}

function fallbackInputsFor(
  type: ChartWorkspaceIndicatorType,
): readonly InputSchema[] {
  switch (type) {
    case "sma":
    case "ema":
      return [
        numberInput("length", "Length", 20, "int", 1),
        sourceInput(),
        numberInput("offset", "Offset", 0, "int", -500, 500),
      ];
    case "moving-average":
      return [
        {
          key: "maType",
          title: "MA Type",
          type: "string",
          defval: "SMA",
          options: ["SMA", "EMA", "WMA", "RMA", "HMA"],
          group: "Settings",
        },
        numberInput("length", "Length", 20, "int", 1),
        sourceInput(),
      ];
    case "bollinger-bands":
      return [
        numberInput("length", "Length", 20, "int", 2),
        sourceInput(),
        numberInput("mult", "Multiplier", 2, "float", 0, 50, 0.1),
      ];
    case "vwap":
      return [
        {
          key: "anchor",
          title: "Anchor Period",
          type: "string",
          defval: "Session",
          options: ["Session", "Day", "Week", "Month", "Quarter", "Year"],
          group: "Settings",
        },
        sourceInput("HLC3"),
        {
          key: "hideDwm",
          title: "Hide VWAP on 1D or Above",
          type: "bool",
          defval: true,
          group: "Settings",
        },
      ];
    case "rsi":
      return [
        numberInput("length", "Length", 14, "int", 1),
        sourceInput(),
        numberInput("overbought", "Overbought", 70, "float", 0, 100, 0.5),
        numberInput("oversold", "Oversold", 30, "float", 0, 100, 0.5),
      ];
    case "macd":
      return [
        numberInput("fastLength", "Fast Length", 12, "int", 1),
        numberInput("slowLength", "Slow Length", 26, "int", 1),
        numberInput("signalLength", "Signal Smoothing", 9, "int", 1),
        sourceInput(),
      ];
    case "stochastic":
      return [
        numberInput("kLength", "%K Length", 14, "int", 1),
        numberInput("kSmoothing", "%K Smoothing", 3, "int", 1, 500),
        numberInput("dLength", "%D Smoothing", 3, "int", 1, 500),
        numberInput("overbought", "Overbought", 80, "float", 0, 100, 0.5),
        numberInput("oversold", "Oversold", 20, "float", 0, 100, 0.5),
      ];
    case "average-true-range":
      return [
        numberInput("length", "Length", 14, "int", 1),
        {
          key: "smoothing",
          title: "Smoothing",
          type: "string",
          defval: "RMA",
          options: ["RMA", "SMA", "EMA", "WMA"],
          group: "Settings",
        },
      ];
    case "momentum":
    case "williams-percent-r":
      return [numberInput("length", "Length", 14, "int", 1), sourceInput()];
    case "supertrend":
      return [
        numberInput("factor", "Factor", 3, "float", 0, 50, 0.1),
        numberInput("atrPeriod", "ATR Length", 10, "int", 1),
      ];
    case "keltner-channels":
      return [
        numberInput("length", "Length", 20, "int", 1),
        numberInput("mult", "Multiplier", 2, "float", 0, 50, 0.1),
        sourceInput(),
      ];
    case "donchian-channels":
      return [numberInput("length", "Length", 20, "int", 1)];
  }
}

export function indicatorInputSchemaFallback(
  type: ChartWorkspaceIndicatorType,
): readonly InputSchema[] {
  return fallbackInputsFor(type);
}
