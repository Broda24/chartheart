import type { ReactElement } from "react";
import {
  annotationKindLabel,
  annotationPointPrices,
  canUndoChartAnnotationRemoval,
  type ChartAnnotationUiState,
  visibleChartAnnotations,
} from "./chart-annotations";

export interface ChartAnnotationsBarProps {
  readonly state: ChartAnnotationUiState;
  readonly onRemove: (annotationId: string) => void;
  readonly onClear: () => void;
  readonly onUndo: () => void;
}

export function ChartAnnotationsBar({
  state,
  onRemove,
  onClear,
  onUndo,
}: ChartAnnotationsBarProps): ReactElement | null {
  const document = state.document;
  if (document === null) {
    return null;
  }
  const visible = visibleChartAnnotations(state);
  const total = document.annotations.length;
  const canUndo = canUndoChartAnnotationRemoval(state);
  return (
    <section
      className="charts-annotations"
      data-testid="chart-annotations"
      aria-label="Quant chart annotations"
      data-ephemeral="true"
      data-symbol={document.symbol}
      data-timeframe={document.timeframe}
      data-range-preset={document.rangePreset}
      data-preset={document.preset}
      data-annotation-count={String(visible.length)}
      data-total-annotations={String(total)}
    >
      <div className="charts-annotations-head">
        <div className="charts-annotations-title">
          <span className="badge charts-annotations-badge">
            Quant overlays · ephemeral
          </span>
          <span
            className="small muted"
            data-testid="chart-annotations-ephemeral"
          >
            Not saved to the chart workspace
          </span>
          <span
            className="small muted"
            data-testid="chart-annotations-count"
          >
            {visible.length} of {total} shown · {document.symbol}{" "}
            {document.timeframe} {document.rangePreset}
          </span>
        </div>
        <div className="charts-annotations-actions">
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-annotations-undo"
            disabled={!canUndo}
            onClick={onUndo}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-annotations-clear"
            disabled={visible.length === 0}
            onClick={onClear}
          >
            Clear annotations
          </button>
        </div>
      </div>
      {visible.length === 0 ? (
        <p
          className="charts-annotations-empty small muted"
          role="status"
          data-testid="chart-annotations-empty"
        >
          All annotations are cleared. Use Undo to restore them or ask Quant to
          recompute overlays.
        </p>
      ) : (
        <ul
          className="charts-annotations-list"
          data-testid="chart-annotation-list"
          aria-label="Active chart overlays"
        >
          {visible.map((annotation) => {
            const prices = annotationPointPrices(annotation);
            return (
              <li
                key={annotation.id}
                className="charts-annotation-row"
                data-testid="chart-annotation"
                data-annotation-id={annotation.id}
                data-annotation-kind={annotation.kind}
                data-annotation-label={annotation.label}
                data-annotation-direction={annotation.direction ?? ""}
                data-annotation-prices={prices.join(",")}
                data-annotation-timestamps={annotation.points
                  .map((point) => String(point.timestampMs))
                  .join(",")}
                data-annotation-points={annotation.points
                  .map(
                    (point) =>
                      `${String(point.timestampMs)}:${point.price}`,
                  )
                  .join(",")}
                data-annotation-zone={
                  annotation.zone === null
                    ? ""
                    : `${annotation.zone.low}:${annotation.zone.high}`
                }
                data-annotation-zone-timestamps={
                  annotation.zone === null
                    ? ""
                    : `${String(annotation.zone.fromTimestampMs)}:${String(annotation.zone.toTimestampMs)}`
                }
                data-annotation-source={annotation.source.sourceId}
              >
                <div className="charts-annotation-main">
                  <span className="charts-annotation-kind">
                    {annotationKindLabel(annotation.kind)}
                  </span>
                  <span
                    className="charts-annotation-label"
                    data-testid="chart-annotation-label"
                  >
                    {annotation.label}
                  </span>
                  <span
                    className="charts-annotation-prices mono"
                    data-testid="chart-annotation-prices"
                  >
                    {annotation.zone === null
                      ? prices.join(" / ")
                      : `${annotation.zone.low} - ${annotation.zone.high}`}
                  </span>
                  <span className="charts-annotation-source small muted">
                    {annotation.source.sourceLabel} ·{" "}
                    {annotation.source.freshness}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm charts-annotation-remove"
                  data-testid="chart-annotation-remove"
                  aria-label={`Remove annotation ${annotation.label}`}
                  onClick={() => onRemove(annotation.id)}
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
