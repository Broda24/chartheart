import { useState, type ReactElement } from "react";
import {
  drawingTypeLabel,
  isHexColor,
  normalizeLineWidth,
  slugifyIdentifier,
} from "./drawing-utils";

export interface ChartDrawingSummary {
  readonly id: string;
  readonly type: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly lineColor: string;
  readonly lineWidth: number;
  readonly text: string | null;
  readonly anchorCount: number;
  readonly createdAt: number;
}

export interface ChartDrawingEditPatch {
  readonly lineColor?: string;
  readonly lineWidth?: number;
  readonly text?: string;
}

export interface ChartObjectTreePanelProps {
  readonly drawings: readonly ChartDrawingSummary[];
  readonly selectedIds: readonly string[];
  readonly onSelect: (id: string) => void;
  readonly onToggleVisibility: (id: string) => void;
  readonly onToggleLock: (id: string) => void;
  readonly onUpdate: (id: string, patch: ChartDrawingEditPatch) => void;
  readonly onRemove: (id: string) => void;
  readonly onClear: () => void;
}

interface EditDraft {
  readonly id: string;
  readonly lineColor: string;
  readonly lineWidth: string;
  readonly text: string;
}

export function ChartObjectTreePanel({
  drawings,
  selectedIds,
  onSelect,
  onToggleVisibility,
  onToggleLock,
  onUpdate,
  onRemove,
  onClear,
}: ChartObjectTreePanelProps): ReactElement {
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const selected = new Set(selectedIds);
  const editing =
    draft === null
      ? null
      : drawings.find((drawing) => drawing.id === draft.id) ?? null;
  return (
    <section
      className="charts-panel-card"
      data-testid="chart-object-tree"
      data-drawing-count={String(drawings.length)}
      data-selected-count={String(selectedIds.length)}
      aria-label="Object Tree"
    >
      <div className="charts-side-panel-meta">
        <p className="small muted">
          Drawings on the active chart. Select to edit, toggle visibility or
          lock, delete one, or clear all as a single undo step.
        </p>
        <div className="charts-panel-actions">
          <span className="badge" data-testid="object-tree-count">
            {drawings.length} {drawings.length === 1 ? "object" : "objects"}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="object-clear"
            disabled={drawings.length === 0}
            aria-label="Clear all drawings"
            onClick={() => {
              setDraft(null);
              onClear();
            }}
          >
            Clear all
          </button>
        </div>
      </div>

      {drawings.length === 0 ? (
        <p
          className="charts-panel-empty small muted"
          role="status"
          data-testid="object-tree-empty"
        >
          No drawings yet. Pick a drawing tool such as Trend line, Horizontal
          line, Rectangle, Fibonacci retracement or Text, then place it on the
          chart.
        </p>
      ) : (
        <ul className="charts-object-list" data-testid="object-tree-list">
          {drawings.map((drawing) => {
            const isSelected = selected.has(drawing.id);
            const typeLabel = drawingTypeLabel(drawing.type);
            const rowSlug = slugifyIdentifier(drawing.id);
            return (
              <li
                key={drawing.id}
                className={
                  isSelected
                    ? "charts-object-row charts-object-row-selected"
                    : "charts-object-row"
                }
                data-testid={`object-row-${drawing.id}`}
                data-drawing-id={drawing.id}
                data-drawing-type={drawing.type}
                data-visible={String(drawing.visible)}
                data-locked={String(drawing.locked)}
                data-selected={String(isSelected)}
                data-line-color={drawing.lineColor}
                data-line-width={String(drawing.lineWidth)}
                data-text={drawing.text ?? ""}
              >
                <div className="charts-object-row-main">
                  <button
                    type="button"
                    className="charts-object-select"
                    aria-pressed={isSelected}
                    data-testid={`object-select-${drawing.id}`}
                    aria-label={`Select ${typeLabel} ${drawing.id}`}
                    onClick={() => onSelect(drawing.id)}
                  >
                    <span className="charts-object-type">{typeLabel}</span>
                    <span className="mono small muted">{drawing.id}</span>
                  </button>
                  <div className="charts-object-controls">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm charts-object-icon-btn"
                      aria-pressed={drawing.visible}
                      aria-label={`${drawing.visible ? "Hide" : "Show"} ${typeLabel} ${drawing.id}`}
                      data-testid={`object-visibility-${drawing.id}`}
                      onClick={() => onToggleVisibility(drawing.id)}
                    >
                      {drawing.visible ? "Eye" : "Hidden"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm charts-object-icon-btn"
                      aria-pressed={drawing.locked}
                      aria-label={`${drawing.locked ? "Unlock" : "Lock"} ${typeLabel} ${drawing.id}`}
                      data-testid={`object-lock-${drawing.id}`}
                      onClick={() => onToggleLock(drawing.id)}
                    >
                      {drawing.locked ? "Locked" : "Lock"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm charts-object-icon-btn"
                      aria-expanded={draft?.id === drawing.id}
                      aria-label={`Edit ${typeLabel} ${drawing.id}`}
                      data-testid={`object-edit-${drawing.id}`}
                      onClick={() => {
                        if (draft?.id === drawing.id) {
                          setDraft(null);
                          return;
                        }
                        onSelect(drawing.id);
                        setDraft({
                          id: drawing.id,
                          lineColor: drawing.lineColor,
                          lineWidth: String(drawing.lineWidth),
                          text: drawing.text ?? "",
                        });
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm charts-object-icon-btn"
                      aria-label={`Delete ${typeLabel} ${drawing.id}`}
                      data-testid={`object-delete-${drawing.id}`}
                      onClick={() => {
                        if (draft?.id === drawing.id) {
                          setDraft(null);
                        }
                        onRemove(drawing.id);
                      }}
                    >
                      Trash
                    </button>
                  </div>
                </div>
                <p className="small muted charts-object-meta">
                  {drawing.anchorCount} {drawing.anchorCount === 1 ? "anchor" : "anchors"}
                  {drawing.text === null || drawing.text.length === 0
                    ? ""
                    : ` · “${drawing.text}”`}
                  {` · ${drawing.lineWidth}px · ${drawing.lineColor}`}
                </p>

                {draft?.id === drawing.id && editing !== null ? (
                  <div
                    className="charts-object-editor"
                    data-testid="drawing-editor"
                    data-drawing-id={drawing.id}
                  >
                    <div className="charts-indicator-field">
                      <label
                        htmlFor={`drawing-edit-color-${rowSlug}`}
                      >
                        Line color
                      </label>
                      <input
                        id={`drawing-edit-color-${rowSlug}`}
                        className="charts-input"
                        type="text"
                        value={draft.lineColor}
                        data-testid="drawing-edit-color"
                        spellCheck={false}
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft({ ...draft, lineColor: value });
                          if (isHexColor(value)) {
                            onUpdate(drawing.id, { lineColor: value });
                          }
                        }}
                      />
                    </div>
                    <div className="charts-indicator-field">
                      <label
                        htmlFor={`drawing-edit-width-${rowSlug}`}
                      >
                        Line width
                      </label>
                      <input
                        id={`drawing-edit-width-${rowSlug}`}
                        className="charts-input"
                        type="number"
                        min={1}
                        max={12}
                        step={1}
                        value={draft.lineWidth}
                        data-testid="drawing-edit-width"
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft({ ...draft, lineWidth: value });
                          const parsed = Number(value);
                          if (Number.isFinite(parsed)) {
                            onUpdate(drawing.id, {
                              lineWidth: normalizeLineWidth(parsed),
                            });
                          }
                        }}
                      />
                    </div>
                    {drawing.text === null ? null : (
                      <div className="charts-indicator-field charts-object-editor-text">
                        <label htmlFor={`drawing-edit-text-${rowSlug}`}>
                          Text
                        </label>
                        <input
                          id={`drawing-edit-text-${rowSlug}`}
                          className="charts-input"
                          type="text"
                          value={draft.text}
                          data-testid="drawing-edit-text"
                          onChange={(event) => {
                            const value = event.target.value;
                            setDraft({ ...draft, text: value });
                            onUpdate(drawing.id, { text: value });
                          }}
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="drawing-edit-done"
                      onClick={() => setDraft(null)}
                    >
                      Done editing
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
