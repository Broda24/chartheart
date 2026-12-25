import type { ReactElement } from "react";
import type { ChartSavedLayout, ChartWorkspaceLayout } from "@chartheart/shared";

export interface ChartsLayoutBarNotice {
  readonly kind: "info" | "warning" | "error";
  readonly message: string;
}

export interface ChartsLayoutBarProps {
  readonly layout: ChartWorkspaceLayout;
  readonly activeCellNumber: number;
  readonly activeCellSymbol: string;
  readonly savedLayouts: readonly ChartSavedLayout[];
  readonly selectedLayoutId: string;
  readonly layoutName: string;
  readonly busy: boolean;
  readonly canPersist: boolean;
  readonly notice: ChartsLayoutBarNotice | null;
  readonly onLayoutChange: (layout: ChartWorkspaceLayout) => void;
  readonly onSelectedLayoutChange: (layoutId: string) => void;
  readonly onLayoutNameChange: (name: string) => void;
  readonly onSave: () => void;
  readonly onLoad: () => void;
  readonly onDelete: () => void;
}

export function ChartsLayoutBar({
  layout,
  activeCellNumber,
  activeCellSymbol,
  savedLayouts,
  selectedLayoutId,
  layoutName,
  busy,
  canPersist,
  notice,
  onLayoutChange,
  onSelectedLayoutChange,
  onLayoutNameChange,
  onSave,
  onLoad,
  onDelete,
}: ChartsLayoutBarProps): ReactElement {
  const hasSelection = selectedLayoutId.length > 0;
  return (
    <div
      className="charts-layout-bar"
      data-testid="charts-layout-bar"
      data-layout={layout}
      aria-label="Chart layout and saved layouts"
    >
      <div
        className="charts-layout-bar-cluster"
        role="group"
        aria-label="Chart layout"
      >
        <span className="charts-toolbar-label">Layout</span>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-pressed={layout === "single"}
          data-testid="chart-layout-single"
          onClick={() => onLayoutChange("single")}
        >
          Single chart
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-pressed={layout === "grid"}
          data-testid="chart-layout-grid"
          onClick={() => onLayoutChange("grid")}
        >
          2×2 grid
        </button>
        <span
          className="badge"
          data-testid="chart-active-cell-label"
          data-layout={layout}
        >
          Cell {activeCellNumber} · {activeCellSymbol}
        </span>
        {layout === "grid" ? (
          <span className="small muted">
            4 cells · shared market feed
          </span>
        ) : null}
      </div>

      <div
        className="charts-layout-bar-cluster charts-layout-bar-saved"
        role="group"
        aria-label="Saved chart layouts"
      >
        <div className="charts-layout-field">
          <label
            htmlFor="chart-saved-layout-select"
            className="charts-control-label"
          >
            Saved layouts
          </label>
          <select
            id="chart-saved-layout-select"
            className="charts-select charts-layout-select"
            data-testid="chart-saved-layout-select"
            value={selectedLayoutId}
            disabled={busy}
            onChange={(event) => onSelectedLayoutChange(event.target.value)}
          >
            <option value="">
              {savedLayouts.length === 0
                ? "No saved layouts"
                : "Select a saved layout…"}
            </option>
            {savedLayouts.map((saved) => (
              <option key={saved.id} value={saved.id}>
                {saved.name} ({saved.layout === "grid" ? "2×2" : "single"})
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          data-testid="chart-saved-layout-load"
          disabled={busy || !hasSelection}
          onClick={onLoad}
        >
          Load layout
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          data-testid="chart-saved-layout-delete"
          disabled={busy || !hasSelection || !canPersist}
          onClick={onDelete}
        >
          Delete layout
        </button>
        <div className="charts-layout-field">
          <label
            htmlFor="chart-saved-layout-name"
            className="charts-control-label"
          >
            Layout name
          </label>
          <input
            id="chart-saved-layout-name"
            type="text"
            className="charts-input charts-layout-name"
            data-testid="chart-saved-layout-name"
            value={layoutName}
            maxLength={80}
            placeholder="e.g. Majors 2×2"
            disabled={busy}
            onChange={(event) => onLayoutNameChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (!busy && canPersist && layoutName.trim().length > 0) {
                  onSave();
                }
              }
            }}
          />
        </div>
        <button
          type="button"
          className="btn btn-sm btn-primary charts-tool-button"
          data-testid="chart-saved-layout-save"
          disabled={
            busy || !canPersist || layoutName.trim().length === 0
          }
          onClick={onSave}
        >
          Save layout
        </button>
      </div>

      {notice === null ? null : (
        <p
          className={
            notice.kind === "error"
              ? "alert alert-error charts-layout-notice"
              : notice.kind === "warning"
                ? "alert alert-warn charts-layout-notice"
                : "small muted charts-layout-notice"
          }
          role={notice.kind === "error" ? "alert" : "status"}
          data-testid="chart-saved-layout-notice"
          data-kind={notice.kind}
        >
          {notice.message}
        </p>
      )}
    </div>
  );
}
