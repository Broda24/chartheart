import type { ReactElement } from "react";
import { getNativeIndicator, type InputSchema, type InputValue } from "@luxalgo/vela";
import type {
  ChartWorkspaceIndicatorConfig,
  ChartWorkspaceIndicatorType,
} from "@chartheart/shared";
import {
  CHART_INDICATOR_CATALOG,
  indicatorCatalogEntry,
  indicatorInputSchemaFallback,
  indicatorTypeLabel,
} from "./indicator-catalog";

export interface IndicatorDiagnosticValue {
  readonly label: string;
  readonly value: string;
}

export interface IndicatorDiagnostic {
  readonly present: boolean;
  readonly seriesCount: number;
  readonly paneId: string | null;
  readonly paneKind: "price" | "study" | null;
  readonly values: readonly IndicatorDiagnosticValue[];
}

export interface ChartIndicatorPanelProps {
  readonly configs: readonly ChartWorkspaceIndicatorConfig[];
  readonly selectedType: ChartWorkspaceIndicatorType;
  readonly diagnostics: Readonly<Record<string, IndicatorDiagnostic>>;
  readonly notice: string | null;
  readonly onSelectType: (type: ChartWorkspaceIndicatorType) => void;
  readonly onAdd: (type: ChartWorkspaceIndicatorType) => void;
  readonly onRemove: (id: string) => void;
  readonly onToggleHidden: (id: string) => void;
  readonly onInputChange: (id: string, key: string, value: InputValue) => void;
}

function inputSchemaFor(type: ChartWorkspaceIndicatorType): readonly InputSchema[] {
  try {
    const schema = getNativeIndicator(type)?.inputsSchema();
    if (schema !== undefined && schema.length > 0) {
      return schema;
    }
  } catch {
    // Fall back to the bundled schema below when the registry is not ready.
  }
  return indicatorInputSchemaFallback(type);
}

function inputTitle(input: InputSchema): string {
  return typeof input.title === "string" && input.title.length > 0
    ? input.title
    : input.key;
}

function IndicatorInput({
  config,
  input,
  onInputChange,
}: {
  readonly config: ChartWorkspaceIndicatorConfig;
  readonly input: InputSchema;
  readonly onInputChange: ChartIndicatorPanelProps["onInputChange"];
}): ReactElement {
  const fieldId = `chart-indicator-${config.id}-${input.key}`;
  const rawValue = config.inputs[input.key] ?? input.defval;
  const testId = `indicator-input-${config.type}-${input.key}`;
  const label = inputTitle(input);
  if (input.type === "bool") {
    return (
      <div className="charts-indicator-field charts-indicator-checkbox">
        <input
          id={fieldId}
          type="checkbox"
          data-testid={testId}
          checked={rawValue === true}
          onChange={(event) =>
            onInputChange(config.id, input.key, event.target.checked)
          }
        />
        <label htmlFor={fieldId}>{label}</label>
      </div>
    );
  }
  if (input.options !== undefined && input.options.length > 0) {
    const value = typeof rawValue === "string" ? rawValue : String(rawValue);
    return (
      <div className="charts-indicator-field">
        <label htmlFor={fieldId}>{label}</label>
        <select
          id={fieldId}
          className="charts-select"
          data-testid={testId}
          value={value}
          onChange={(event) =>
            onInputChange(config.id, input.key, event.target.value)
          }
        >
          {input.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (input.type === "int" || input.type === "float") {
    const value = typeof rawValue === "number" ? String(rawValue) : String(rawValue);
    const step =
      input.step ?? (input.type === "int" ? 1 : undefined);
    return (
      <div className="charts-indicator-field">
        <label htmlFor={fieldId}>{label}</label>
        <input
          id={fieldId}
          className="charts-input"
          type="number"
          inputMode="decimal"
          data-testid={testId}
          value={value}
          {...(input.min === undefined ? {} : { min: input.min })}
          {...(input.max === undefined ? {} : { max: input.max })}
          {...(step === undefined ? {} : { step })}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            if (!Number.isFinite(parsed)) {
              return;
            }
            const min = input.min ?? Number.NEGATIVE_INFINITY;
            const max = input.max ?? Number.POSITIVE_INFINITY;
            const clamped = Math.min(max, Math.max(min, parsed));
            const next =
              input.type === "int" ? Math.trunc(clamped) : clamped;
            onInputChange(config.id, input.key, next);
          }}
        />
      </div>
    );
  }
  const value = typeof rawValue === "string" ? rawValue : String(rawValue);
  return (
    <div className="charts-indicator-field">
      <label htmlFor={fieldId}>{label}</label>
      <input
        id={fieldId}
        className="charts-input"
        type="text"
        data-testid={testId}
        value={value}
        onChange={(event) =>
          onInputChange(config.id, input.key, event.target.value)
        }
      />
    </div>
  );
}

export function ChartIndicatorPanel({
  configs,
  selectedType,
  diagnostics,
  notice,
  onSelectType,
  onAdd,
  onRemove,
  onToggleHidden,
  onInputChange,
}: ChartIndicatorPanelProps): ReactElement {
  const activeTypes = new Set(configs.map((config) => config.type));
  const selectedAlreadyActive = activeTypes.has(selectedType);
  return (
    <section
      id="chart-indicator-panel"
      className="charts-indicator-panel"
      data-testid="chart-indicator-panel"
      aria-label="Indicators"
    >
      <div className="charts-indicator-picker">
        <div className="charts-indicator-picker-copy">
          <span className="eyebrow">Built-in Vela indicators</span>
          <p className="small muted">
            Add, configure and remove native studies. Values and panes update
            from validated chart bars.
          </p>
        </div>
        <div className="charts-indicator-picker-form">
          <div className="charts-control-field">
            <label
              htmlFor="chart-indicator-type"
              className="charts-control-label"
            >
              Indicator
            </label>
            <select
              id="chart-indicator-type"
              className="charts-select"
              data-testid="indicator-type-select"
              value={selectedType}
              onChange={(event) => {
                const next = event.target.value;
                const entry = CHART_INDICATOR_CATALOG.find(
                  (candidate) => candidate.type === next,
                );
                if (entry !== undefined) {
                  onSelectType(entry.type);
                }
              }}
            >
              {CHART_INDICATOR_CATALOG.map((entry) => {
                const present = activeTypes.has(entry.type);
                return (
                  <option
                    key={entry.type}
                    value={entry.type}
                    disabled={present}
                  >
                    {entry.label}
                    {present ? " · added" : ""}
                  </option>
                );
              })}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="indicator-add"
            data-indicator-type={selectedType}
            disabled={selectedAlreadyActive}
            onClick={() => onAdd(selectedType)}
          >
            Add indicator
          </button>
        </div>
      </div>

      {notice === null ? null : (
        <p
          className="alert alert-warn small"
          role="status"
          data-testid="indicator-notice"
        >
          {notice}
        </p>
      )}

      {configs.length === 0 ? (
        <p
          className="charts-indicator-empty small muted"
          role="status"
          data-testid="indicator-list-empty"
        >
          No indicators added. Choose a built-in study such as SMA, RSI or
          MACD, then add it to the active chart.
        </p>
      ) : (
        <ul
          className="charts-indicator-list"
          data-testid="indicator-config-list"
        >
          {configs.map((config) => {
            const diagnostic = diagnostics[config.id];
            const title = indicatorTypeLabel(config.type);
            const entry = indicatorCatalogEntry(config.type);
            const panelMode = entry.overlay ? "price" : "new pane";
            return (
              <li
                key={config.id}
                className="charts-indicator-card"
                data-testid={`indicator-row-${config.type}`}
                data-indicator-id={config.id}
                data-indicator-type={config.type}
                data-hidden={String(config.hidden)}
                data-inputs={JSON.stringify(config.inputs)}
                data-series-count={String(diagnostic?.seriesCount ?? 0)}
                data-pane-id={diagnostic?.paneId ?? ""}
                data-pane-kind={diagnostic?.paneKind ?? ""}
                data-present={String(diagnostic?.present ?? false)}
              >
                <div className="charts-indicator-head">
                  <div className="charts-indicator-identity">
                    <strong
                      className="charts-indicator-name"
                      data-testid={`indicator-title-${config.type}`}
                    >
                      {title}
                    </strong>
                    <span className="badge">{panelMode}</span>
                    {config.hidden ? (
                      <span className="badge badge-warn">Hidden</span>
                    ) : diagnostic?.seriesCount === 0 ? (
                      <span className="badge badge-warn">Computing</span>
                    ) : (
                      <span className="badge badge-up">
                        {diagnostic?.seriesCount ?? 0} series
                      </span>
                    )}
                  </div>
                  <div className="charts-indicator-actions">
                    <span
                      className="small muted mono charts-indicator-values"
                      data-testid={`indicator-values-${config.type}`}
                    >
                      {config.hidden
                        ? "Hidden"
                        : diagnostic !== undefined &&
                            diagnostic.values.length > 0
                          ? diagnostic.values.map((row, index) => (
                              <span
                                key={`${row.label}-${String(index)}`}
                                data-testid={`indicator-value-${config.type}-${String(index)}`}
                                data-label={row.label}
                                data-value={row.value}
                              >
                                {index > 0 ? " · " : ""}
                                {row.label} {row.value}
                              </span>
                            ))
                          : "Waiting for values…"}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm charts-tool-button"
                      aria-pressed={!config.hidden}
                      aria-label={`${config.hidden ? "Show" : "Hide"} ${title}`}
                      data-testid={`indicator-toggle-${config.type}`}
                      onClick={() => onToggleHidden(config.id)}
                    >
                      {config.hidden ? "Show" : "Hide"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm charts-tool-button"
                      aria-label={`Remove ${title}`}
                      data-testid={`indicator-remove-${config.type}`}
                      onClick={() => onRemove(config.id)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
                <div className="charts-indicator-inputs">
                  {inputSchemaFor(config.type).map((input) => (
                    <IndicatorInput
                      key={input.key}
                      config={config}
                      input={input}
                      onInputChange={onInputChange}
                    />
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
