import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import {
  ApiError,
  exportAuditEvents,
  fetchAuditEvents,
  type AuditEvent,
  type AuditQueryFilters,
} from "./api";

const AUDIT_CATEGORIES = [
  "auth",
  "admin",
  "provider",
  "agent",
  "approval",
  "backtest",
  "kill_switch",
  "retention",
] as const;

const AUDIT_ACTIONS = [
  "auth.setup.completed",
  "auth.setup.failed",
  "auth.login.succeeded",
  "auth.login.failed",
  "auth.login.throttled",
  "auth.logout",
  "auth.logout_all",
  "provider.credentials.saved",
  "provider.configuration.saved",
  "provider.credentials.deleted",
  "provider.connection.tested",
  "provider.disabled",
  "provider.enabled",
  "vault.rotated",
  "vault.locked_denied",
  "watchlist.symbol.added",
  "watchlist.symbol.removed",
  "chart.workspace.saved",
  "chart.layout.saved",
  "chart.layout.deleted",
  "kill_switch.enabled",
  "kill_switch.disabled",
  "audit.retention.pruned",
  "quant.chat.completed",
  "quant.chat.failed",
  "quant.run.started",
  "quant.run.completed",
  "quant.run.failed",
  "quant.run.blocked",
  "quant.step.completed",
  "quant.tool.completed",
  "quant.tool.failed",
  "quant.tool.blocked",
  "quant.daily_brief.completed",
  "quant.daily_brief.failed",
  "quant.daily_brief.unavailable",
  "quant.daily_brief.blocked",
  "quant.approval.requested",
  "quant.approval.approved",
  "quant.approval.denied",
  "quant.approval.expired",
  "quant.approval.rejected",
  "quant.backtest.queued",
  "quant.backtest.started",
  "quant.backtest.completed",
  "quant.backtest.failed",
  "quant.backtest.cancelled",
  "quant.backtest.blocked",
] as const;

const AUDIT_PROVIDERS = [
  "coinbase",
  "alpaca",
  "treasury",
  "fed_h10",
  "bls",
  "bea",
  "rss",
  "fear_greed",
  "deribit",
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;

const AUDIT_OUTCOMES = [
  "created",
  "replaced",
  "deleted",
  "success",
  "failed",
  "denied",
  "enabled",
  "disabled",
  "pruned",
  "cancelled",
  "blocked",
] as const;

const CATEGORY_LABELS: Record<string, string> = {
  auth: "Auth",
  admin: "Admin",
  provider: "Provider / Vault",
  agent: "Agent / Quant",
  approval: "Approval",
  backtest: "Backtest",
  kill_switch: "Kill Switch",
  retention: "Retention",
};

export interface AuditFilterDraft {
  readonly category: string;
  readonly action: string;
  readonly provider: string;
  readonly outcome: string;
  readonly from: string;
  readonly to: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilterDraft = {
  category: "",
  action: "",
  provider: "",
  outcome: "",
  from: "",
  to: "",
};

function draftToFilters(draft: AuditFilterDraft): AuditQueryFilters {
  return {
    ...(draft.category === "" ? {} : { category: draft.category }),
    ...(draft.action === "" ? {} : { action: draft.action }),
    ...(draft.provider === "" ? {} : { provider: draft.provider }),
    ...(draft.outcome === "" ? {} : { outcome: draft.outcome }),
    ...(draft.from.trim() === "" ? {} : { from: draft.from.trim() }),
    ...(draft.to.trim() === "" ? {} : { to: draft.to.trim() }),
  };
}

export type AuditPanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly events: readonly AuditEvent[];
      readonly total: number;
      readonly limit: number;
      readonly offset: number;
    };

export interface AuditPanelProps {
  readonly draft: AuditFilterDraft;
  readonly state: AuditPanelState;
  readonly exporting: boolean;
  readonly exportNotice: string | null;
  readonly exportError: string | null;
  readonly onDraftChange: (field: keyof AuditFilterDraft, value: string) => void;
  readonly onApply: () => void;
  readonly onReset: () => void;
  readonly onExport: () => void;
  readonly onRetry: () => void;
  readonly onPage: (offset: number) => void;
  readonly onLimitChange: (limit: number) => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
}

function metadataText(metadata: Readonly<Record<string, unknown>>): string {
  try {
    return JSON.stringify(metadata);
  } catch {
    return "{}";
  }
}

export function AuditPanel({
  draft,
  state,
  exporting,
  exportNotice,
  exportError,
  onDraftChange,
  onApply,
  onReset,
  onExport,
  onRetry,
  onPage,
  onLimitChange,
}: AuditPanelProps): ReactElement {
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onApply();
  };
  const limit = state.kind === "ready" ? state.limit : 50;
  const offset = state.kind === "ready" ? state.offset : 0;
  const total = state.kind === "ready" ? state.total : 0;
  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(total, offset + limit);

  return (
    <section className="audit-page" aria-labelledby="audit-title" data-testid="audit-page">
      <div className="settings-head">
        <div>
          <span className="eyebrow">Admin · append-only audit trail</span>
          <h1 id="audit-title">Audit Log</h1>
          <p className="muted">
            Read-only view of security, admin, provider, agent, approval,
            backtest, Kill Switch and retention events. Records contain fixed
            metadata only; secrets and raw chat text are never stored here.
          </p>
        </div>
        <div className="audit-head-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={onExport}
            disabled={exporting || state.kind === "loading"}
            data-testid="audit-export"
          >
            {exporting ? "Exporting…" : "Export JSON"}
          </button>
        </div>
      </div>

      <form className="card audit-filters" onSubmit={handleSubmit} aria-label="Audit Log filters">
        <div className="audit-filter-grid">
          <div className="field">
            <label htmlFor="audit-filter-category">Category</label>
            <select
              id="audit-filter-category"
              value={draft.category}
              onChange={(event) => onDraftChange("category", event.target.value)}
            >
              <option value="">All categories</option>
              {AUDIT_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {CATEGORY_LABELS[category] ?? category}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="audit-filter-action">Action</label>
            <select
              id="audit-filter-action"
              value={draft.action}
              onChange={(event) => onDraftChange("action", event.target.value)}
            >
              <option value="">All actions</option>
              {AUDIT_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {action}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="audit-filter-provider">Provider</label>
            <select
              id="audit-filter-provider"
              value={draft.provider}
              onChange={(event) => onDraftChange("provider", event.target.value)}
            >
              <option value="">All providers</option>
              {AUDIT_PROVIDERS.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="audit-filter-outcome">Outcome</label>
            <select
              id="audit-filter-outcome"
              value={draft.outcome}
              onChange={(event) => onDraftChange("outcome", event.target.value)}
            >
              <option value="">All outcomes</option>
              {AUDIT_OUTCOMES.map((outcome) => (
                <option key={outcome} value={outcome}>
                  {outcome}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="audit-filter-from">From (ISO UTC)</label>
            <input
              id="audit-filter-from"
              type="text"
              placeholder="2026-12-26T00:00:00Z"
              autoComplete="off"
              spellCheck={false}
              value={draft.from}
              onChange={(event) => onDraftChange("from", event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="audit-filter-to">To (ISO UTC)</label>
            <input
              id="audit-filter-to"
              type="text"
              placeholder="2026-12-27T00:00:00Z"
              autoComplete="off"
              spellCheck={false}
              value={draft.to}
              onChange={(event) => onDraftChange("to", event.target.value)}
            />
          </div>
        </div>
        <div className="audit-filter-actions">
          <button type="submit" className="btn btn-primary" data-testid="audit-apply-filters">
            Apply filters
          </button>
          <button type="button" className="btn" onClick={onReset}>
            Reset filters
          </button>
          <label htmlFor="audit-page-size" className="audit-page-size">
            Page size
            <select
              id="audit-page-size"
              value={limit}
              onChange={(event) => onLimitChange(Number(event.target.value))}
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
        </div>
      </form>

      {exportNotice === null ? null : (
        <p className="alert alert-success" role="status">
          {exportNotice}
        </p>
      )}
      {exportError === null ? null : (
        <p className="alert alert-error" role="alert">
          {exportError}
        </p>
      )}

      {state.kind === "loading" ? (
        <div className="card home-card" role="status" aria-live="polite">
          <div className="state-block">
            <span className="spinner" aria-hidden="true" />
            <p>Loading Audit Log events…</p>
          </div>
        </div>
      ) : state.kind === "error" ? (
        <div className="card home-card">
          <div className="home-body">
            <p className="alert alert-error" role="alert">
              {state.message}
            </p>
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              Retry Audit Log
            </button>
          </div>
        </div>
      ) : state.events.length === 0 ? (
        <div className="card home-card" data-testid="audit-empty">
          <div className="home-body">
            <p className="muted">
              No audit events match these filters. Widen the category, action or
              date range and try again.
            </p>
          </div>
        </div>
      ) : (
        <div className="card audit-table-card">
          <div className="audit-table-meta" data-testid="audit-range">
            Showing {first}–{last} of {total} event{total === 1 ? "" : "s"} · newest first
          </div>
          <div className="audit-table-scroll">
            <table className="audit-table" aria-label="Audit Log events" data-testid="audit-table">
              <thead>
                <tr>
                  <th scope="col">Occurred (UTC)</th>
                  <th scope="col">Category</th>
                  <th scope="col">Action</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Provider</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Metadata</th>
                </tr>
              </thead>
              <tbody>
                {state.events.map((event) => {
                  const category =
                    event.action.startsWith("auth.")
                      ? "auth"
                      : event.action.startsWith("kill_switch.")
                        ? "kill_switch"
                        : event.action.startsWith("audit.retention.")
                          ? "retention"
                          : event.action.startsWith("quant.approval.")
                            ? "approval"
                            : event.action.startsWith("quant.backtest.")
                              ? "backtest"
                              : event.action.startsWith("quant.")
                                ? "agent"
                                : event.action.startsWith("provider.") ||
                                    event.action.startsWith("vault.")
                                  ? "provider"
                                  : "admin";
                  return (
                    <tr key={event.id} data-testid="audit-row" data-action={event.action}>
                      <td className="mono audit-time">{formatTimestamp(event.occurredAt)}</td>
                      <td>
                        <span className="badge">{CATEGORY_LABELS[category] ?? category}</span>
                      </td>
                      <td className="mono">{event.action}</td>
                      <td>{event.actor}</td>
                      <td className="mono">{event.provider ?? "—"}</td>
                      <td>
                        <span className="badge">{event.outcome}</span>
                      </td>
                      <td>
                        <pre className="audit-metadata">
                          <code>{metadataText(event.metadata)}</code>
                        </pre>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="audit-pagination">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onPage(Math.max(0, offset - limit))}
              disabled={offset <= 0}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onPage(offset + limit)}
              disabled={offset + limit >= total}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function AuditPage({
  onRefreshSession,
}: {
  readonly csrfToken: string;
  readonly onRefreshSession: () => Promise<void>;
}): ReactElement {
  const [draft, setDraft] = useState<AuditFilterDraft>(EMPTY_AUDIT_FILTERS);
  const [applied, setApplied] = useState<AuditQueryFilters>({});
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(50);
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<AuditPanelState>({ kind: "loading" });
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetchAuditEvents(applied, { limit, offset });
        if (!cancelled) {
          setState({
            kind: "ready",
            events: response.events,
            total: response.total,
            limit: response.limit,
            offset: response.offset,
          });
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        if (error instanceof ApiError && error.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        setState({
          kind: "error",
          message:
            error instanceof ApiError
              ? error.message
              : "Could not load the Audit Log. Check that the Chartheart API and Postgres are running, then retry.",
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applied, limit, offset, onRefreshSession, reloadToken]);

  const handleApply = useCallback((): void => {
    setApplied(draftToFilters(draft));
    setOffset(0);
    setExportNotice(null);
    setExportError(null);
  }, [draft]);

  const handleReset = useCallback((): void => {
    setDraft(EMPTY_AUDIT_FILTERS);
    setApplied({});
    setOffset(0);
    setExportNotice(null);
    setExportError(null);
  }, []);

  const handleExport = useCallback(async (): Promise<void> => {
    if (exporting) {
      return;
    }
    setExporting(true);
    setExportNotice(null);
    setExportError(null);
    try {
      const result = await exportAuditEvents(applied);
      const blob = new Blob([result.text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportNotice(
        `Exported ${String(result.response.count)} event${result.response.count === 1 ? "" : "s"} to ${result.filename}${result.response.truncated ? " (bounded export truncated)" : ""}.`,
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === "unauthenticated") {
        await onRefreshSession();
        return;
      }
      setExportError(
        error instanceof ApiError
          ? error.message
          : "Could not export the Audit Log JSON.",
      );
    } finally {
      setExporting(false);
    }
  }, [applied, exporting, onRefreshSession]);

  return (
    <AuditPanel
      draft={draft}
      state={state}
      exporting={exporting}
      exportNotice={exportNotice}
      exportError={exportError}
      onDraftChange={(field, value) =>
        setDraft((current) => ({ ...current, [field]: value }))
      }
      onApply={handleApply}
      onReset={handleReset}
      onExport={() => void handleExport()}
      onRetry={() => setReloadToken((token) => token + 1)}
      onPage={(nextOffset) => setOffset(Math.max(0, nextOffset))}
      onLimitChange={(nextLimit) => {
        setLimit(nextLimit);
        setOffset(0);
      }}
    />
  );
}
