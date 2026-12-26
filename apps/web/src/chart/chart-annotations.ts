import type {
  QuantChartAnnotation,
  QuantChartAnnotationPoint,
  QuantChartAnnotations,
  QuantChartAnnotationKind,
  QuantChartContext,
} from "../quant/quant-types";

export const EMPTY_CHART_ANNOTATION_UI_STATE: ChartAnnotationUiState = {
  document: null,
  removedIds: [],
  undoStack: [],
};

export interface ChartAnnotationUiState {
  readonly document: QuantChartAnnotations | null;
  readonly removedIds: readonly string[];
  readonly undoStack: readonly (readonly string[])[];
}

export interface VelaAnnotationAnchors {
  readonly time: number;
  readonly price: number;
}

export interface VelaAnnotationDrawingSpec {
  readonly type:
    | "trendline"
    | "hline"
    | "box"
    | "arrowmarkup"
    | "arrowmarkdown"
    | "text";
  readonly anchors: readonly VelaAnnotationAnchors[];
  readonly style: {
    readonly lineColor: string;
    readonly lineWidth: number;
    readonly lineStyle: "solid" | "dashed" | "dotted";
    readonly fillColor?: string;
    readonly fillOpacity?: number;
  };
  readonly text: {
    readonly value: string;
    readonly color: string;
    readonly size: "small";
    readonly hAlign: "left";
    readonly vAlign: "top";
  };
  readonly props?: Readonly<Record<string, unknown>>;
}

function toAnchor(point: QuantChartAnnotationPoint): VelaAnnotationAnchors {
  return {
    time: point.timestampMs,
    price: Number(point.price),
  };
}

function toSpecText(annotation: QuantChartAnnotation): VelaAnnotationDrawingSpec["text"] {
  return {
    value: annotation.label,
    color: annotation.style.color,
    size: "small",
    hAlign: "left",
    vAlign: "top",
  };
}

function toSpecLineStyle(
  annotation: QuantChartAnnotation,
  includeFill: boolean,
): VelaAnnotationDrawingSpec["style"] {
  return {
    lineColor: annotation.style.color,
    lineWidth: annotation.style.lineWidth,
    lineStyle: annotation.style.lineStyle,
    ...(includeFill &&
    annotation.style.fillColor !== null &&
    annotation.style.fillOpacity !== null
      ? {
          fillColor: annotation.style.fillColor,
          fillOpacity: annotation.style.fillOpacity,
        }
      : {}),
  };
}

export function toVelaAnnotationDrawing(
  annotation: QuantChartAnnotation,
): VelaAnnotationDrawingSpec | null {
  const first = annotation.points[0];
  if (first === undefined) {
    return null;
  }
  const text = toSpecText(annotation);
  switch (annotation.kind) {
    case "trendline": {
      const second = annotation.points[1];
      if (second === undefined) {
        return null;
      }
      return {
        type: "trendline",
        anchors: [toAnchor(first), toAnchor(second)],
        style: toSpecLineStyle(annotation, false),
        text,
      };
    }
    case "range_high":
    case "range_low":
    case "support_shelf":
      return {
        type: "hline",
        anchors: [toAnchor(first)],
        style: toSpecLineStyle(annotation, false),
        text,
      };
    case "demand_zone":
    case "supply_zone":
    case "fvg": {
      const second = annotation.points[1];
      if (second === undefined) {
        return null;
      }
      return {
        type: "box",
        anchors: [toAnchor(first), toAnchor(second)],
        style: toSpecLineStyle(annotation, true),
        text,
        props: { midline: false },
      };
    }
    case "liquidity_sweep":
      return {
        type:
          annotation.direction === "bullish" ? "arrowmarkup" : "arrowmarkdown",
        anchors: [toAnchor(first)],
        style: toSpecLineStyle(annotation, false),
        text,
      };
    default:
      return null;
  }
}

export function annotationDocumentMatchesContext(
  document: QuantChartAnnotations,
  context: QuantChartContext,
): boolean {
  return (
    document.symbol === context.symbol &&
    document.timeframe === context.timeframe &&
    document.rangePreset === context.rangePreset
  );
}

export function applyAnnotationDocument(
  document: QuantChartAnnotations,
): ChartAnnotationUiState {
  return {
    document,
    removedIds: [],
    undoStack: [],
  };
}

export function synchronizeAnnotationState(
  state: ChartAnnotationUiState,
  document: QuantChartAnnotations | null,
  context: QuantChartContext,
): ChartAnnotationUiState {
  if (document === null || !annotationDocumentMatchesContext(document, context)) {
    if (state.document === null && state.removedIds.length === 0) {
      return state;
    }
    return EMPTY_CHART_ANNOTATION_UI_STATE;
  }
  if (state.document === document) {
    return state;
  }
  return applyAnnotationDocument(document);
}

export function visibleChartAnnotations(
  state: ChartAnnotationUiState,
): readonly QuantChartAnnotation[] {
  if (state.document === null) {
    return [];
  }
  if (state.removedIds.length === 0) {
    return state.document.annotations;
  }
  const removed = new Set(state.removedIds);
  return state.document.annotations.filter(
    (annotation) => !removed.has(annotation.id),
  );
}

export function removeChartAnnotation(
  state: ChartAnnotationUiState,
  annotationId: string,
): ChartAnnotationUiState {
  if (state.document === null) {
    return state;
  }
  const exists = state.document.annotations.some(
    (annotation) => annotation.id === annotationId,
  );
  if (!exists || state.removedIds.includes(annotationId)) {
    return state;
  }
  return {
    ...state,
    removedIds: [...state.removedIds, annotationId],
    undoStack: [...state.undoStack, [annotationId]],
  };
}

export function clearChartAnnotations(
  state: ChartAnnotationUiState,
): ChartAnnotationUiState {
  const visible = visibleChartAnnotations(state);
  if (visible.length === 0) {
    return state;
  }
  const visibleIds = visible.map((annotation) => annotation.id);
  return {
    ...state,
    removedIds: state.document?.annotations.map((annotation) => annotation.id) ?? [],
    undoStack: [...state.undoStack, visibleIds],
  };
}

export function undoChartAnnotationRemoval(
  state: ChartAnnotationUiState,
): ChartAnnotationUiState {
  const last = state.undoStack[state.undoStack.length - 1];
  if (last === undefined) {
    return state;
  }
  const restored = new Set(last);
  return {
    ...state,
    removedIds: state.removedIds.filter((id) => !restored.has(id)),
    undoStack: state.undoStack.slice(0, -1),
  };
}

export function canUndoChartAnnotationRemoval(
  state: ChartAnnotationUiState,
): boolean {
  return state.undoStack.length > 0;
}

export function annotationPointPrices(
  annotation: QuantChartAnnotation,
): readonly string[] {
  const prices: string[] = [];
  for (const point of annotation.points) {
    if (!prices.includes(point.price)) {
      prices.push(point.price);
    }
  }
  return prices;
}

export function annotationKindLabel(kind: QuantChartAnnotationKind): string {
  switch (kind) {
    case "trendline":
      return "Trendline";
    case "range_high":
      return "Range high";
    case "range_low":
      return "Range low";
    case "support_shelf":
      return "Support shelf";
    case "demand_zone":
      return "Demand zone";
    case "supply_zone":
      return "Supply zone";
    case "fvg":
      return "Fair value gap";
    case "liquidity_sweep":
      return "Liquidity sweep";
  }
}
