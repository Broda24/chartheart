import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
} from "react";
import {
  formatFreshnessLabel,
  formatUtcTimestamp,
} from "@chartheart/shared/display";
import { ApiError } from "./api";
import {
  fetchDailyBrief,
  generateDailyBrief,
} from "./daily-brief-api";
import type {
  DailyBrief,
  DailyBriefOutcome,
  DailyBriefSnapshot,
} from "./daily-brief";
import { SafeMarkdown, sanitizeMarkdownLinkUrl } from "./SafeMarkdown";

export type DailyBriefPanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "empty"; readonly snapshot: DailyBriefSnapshot }
  | {
      readonly kind: "ready";
      readonly snapshot: DailyBriefSnapshot;
      readonly brief: DailyBrief;
    };

function modeLabel(mode: DailyBrief["run"]["mode"]): string {
  if (mode === "local_only") {
    return "Local-only · no cloud fallback";
  }
  if (mode === "explicit") {
    return "Explicit provider/model";
  }
  return "Auto configured provider";
}

function snapshotSummary(snapshot: DailyBriefSnapshot): string {
  const score =
    snapshot.macroScore !== null && snapshot.macroLabel !== null
      ? `${String(snapshot.macroScore)} / 100 ${snapshot.macroLabel}`
      : "No validated score";
  return `${score} · rule set v${snapshot.macroRuleSetVersion} · ${String(snapshot.marketReadyTileCount)} ready / ${String(snapshot.marketGapTileCount)} gap tiles`;
}

function handleSettingsClick(
  event: MouseEvent<HTMLAnchorElement>,
  onNavigate?: (to: string) => void,
): void {
  if (onNavigate === undefined) {
    return;
  }
  event.preventDefault();
  onNavigate("/settings");
}

function BriefCitations({
  brief,
}: {
  readonly brief: DailyBrief;
}): ReactElement {
  return (
    <div className="brief-section" data-testid="daily-brief-citations">
      <h3 className="brief-section-title">Sources &amp; citations</h3>
      {brief.citations.length === 0 ? (
        <p className="small muted" data-testid="daily-brief-citations-empty">
          No validated source citations were available for this snapshot.
        </p>
      ) : (
        <ul className="brief-citation-list">
          {brief.citations.map((citation) => {
            const safeUrl =
              citation.url === null
                ? null
                : sanitizeMarkdownLinkUrl(citation.url);
            return (
              <li
                key={citation.id}
                id={`daily-brief-citation-${citation.id}`}
                data-testid={`daily-brief-citation-${citation.id}`}
                data-citation-id={citation.id}
                data-source-id={citation.sourceId}
              >
                <span className="badge brief-citation-id">[{citation.id}]</span>{" "}
                <strong>{citation.sourceLabel}</strong>{" "}
                <span className="mono muted">({citation.sourceId})</span>
                <span className="small muted">
                  {" "}
                  · as of{" "}
                  {citation.asOf === null
                    ? "unavailable"
                    : formatUtcTimestamp(citation.asOf)}
                  {citation.freshness === null
                    ? ""
                    : ` · ${formatFreshnessLabel(citation.freshness)}`}
                </span>
                {safeUrl === null ? null : (
                  <>
                    {" "}
                    ·{" "}
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Official source
                    </a>
                  </>
                )}
                {citation.gap === null ? null : (
                  <span className="small muted"> · gap: {citation.gap}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function BriefGaps({ brief }: { readonly brief: DailyBrief }): ReactElement {
  return (
    <div className="brief-section" data-testid="daily-brief-gaps">
      <h3 className="brief-section-title">Explicit data gaps</h3>
      {brief.gaps.length === 0 ? (
        <p className="small muted" data-testid="daily-brief-gaps-empty">
          No gaps were recorded in this validated snapshot.
        </p>
      ) : (
        <>
          <p className="small muted">
            Missing inputs and tiles are listed as gaps only. The model does not
            fill, estimate or invent them.
          </p>
          <ul className="brief-gap-list">
            {brief.gaps.map((gap, index) => (
              <li
                key={`${gap.code}-${gap.sourceId ?? "global"}-${String(index)}`}
                data-testid="daily-brief-gap"
                data-gap-code={gap.code}
                data-source-id={gap.sourceId ?? ""}
              >
                <span className="badge brief-gap-code">{gap.code}</span>{" "}
                {gap.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export interface DailyBriefPanelProps {
  readonly state: DailyBriefPanelState;
  readonly generating: boolean;
  readonly actionError: string | null;
  readonly notice: string | null;
  readonly lastOutcome: DailyBriefOutcome | null;
  readonly onRetry: () => void;
  readonly onGenerate: (action: "generate" | "regenerate") => void;
  readonly onNavigate?: (to: string) => void;
  readonly killSwitchPaused?: boolean;
}

export function DailyBriefPanel({
  state,
  generating,
  actionError,
  notice,
  lastOutcome,
  onRetry,
  onGenerate,
  onNavigate,
  killSwitchPaused = false,
}: DailyBriefPanelProps): ReactElement {
  const badge =
    state.kind === "ready"
      ? "AI explanation · deterministic values unchanged"
      : state.kind === "unavailable"
        ? "Unavailable · no AI provider"
        : state.kind === "error"
          ? "Error"
          : state.kind === "loading"
            ? "Loading"
            : "Not generated";

  return (
    <section
      className="card daily-brief-card"
      aria-labelledby="daily-brief-title"
      data-testid="daily-brief"
      data-state={state.kind}
      data-generating={generating ? "true" : "false"}
      data-last-outcome={lastOutcome ?? ""}
    >
      <div className="card-head daily-brief-head">
        <div>
          <span className="eyebrow">
            Quant explains the validated snapshot · never replaces it
          </span>
          <h2 id="daily-brief-title" className="card-title">
            AI Daily Brief
          </h2>
        </div>
        <span className="badge" data-testid="daily-brief-badge">
          {badge}
        </span>
      </div>

      {killSwitchPaused ? (
        <p
          className="alert alert-warn"
          role="status"
          data-testid="daily-brief-kill-switch"
        >
          The global Kill Switch is active. AI Daily Brief generation is paused;
          deterministic Market Pulse sections remain available.
        </p>
      ) : null}
      {actionError === null ? null : (
        <p
          className="alert alert-error"
          role="alert"
          data-testid="daily-brief-action-error"
        >
          {actionError}
        </p>
      )}
      {notice === null ? null : (
        <p
          className="alert alert-success"
          role="status"
          data-testid="daily-brief-notice"
        >
          {notice}
        </p>
      )}
      {generating ? (
        <div
          className="state-block daily-brief-generating"
          role="status"
          aria-live="polite"
          data-testid="daily-brief-generating"
        >
          <span className="spinner" aria-hidden="true" />
          <p>Generating AI Daily Brief from the validated Market Pulse snapshot…</p>
        </div>
      ) : null}

      {state.kind === "loading" ? (
        <div className="state-block" role="status" aria-live="polite" data-testid="daily-brief-loading">
          <span className="spinner" aria-hidden="true" />
          <p>Loading AI Daily Brief…</p>
          <p className="small muted">
            Dependency: Chartheart API /api/quant/daily-brief and the configured
            AI provider registry.
          </p>
        </div>
      ) : state.kind === "error" ? (
        <div className="market-state" role="alert" data-testid="daily-brief-error">
          <h3 className="market-state-title">AI Daily Brief unavailable</h3>
          <p>{state.message}</p>
          <p className="small muted">
            Dependency: Chartheart API /api/quant/daily-brief. Deterministic
            Market Pulse sections continue to work without the brief.
          </p>
          <div className="market-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRetry}
              data-testid="daily-brief-retry"
            >
              Retry Daily Brief
            </button>
          </div>
        </div>
      ) : state.kind === "unavailable" ? (
        <div
          className="market-state"
          role="status"
          data-testid="daily-brief-unavailable"
        >
          <h3 className="market-state-title">
            AI Daily Brief requires a configured AI provider
          </h3>
          <p>{state.reason}</p>
          <p className="small muted">
            Dependency: configured BYOK AI provider in Settings. Market Pulse
            and its deterministic Macro-Regime-Score remain complete without an
            LLM.
          </p>
          <div className="market-actions">
            <a
              className="btn btn-sm"
              href="/settings"
              onClick={(event) => handleSettingsClick(event, onNavigate)}
              data-testid="daily-brief-settings-link"
            >
              Configure AI provider in Settings
            </a>
          </div>
        </div>
      ) : state.kind === "empty" ? (
        <div className="daily-brief-empty" data-testid="daily-brief-empty">
          <div className="market-state" role="status">
            <h3 className="market-state-title">
              No AI Daily Brief for this snapshot yet
            </h3>
            <p>
              Generate a source-cited explanation of the current validated
              Macro-Regime-Score, inputs and market snapshot values. The brief
              never changes deterministic values or fills gaps.
            </p>
            <p className="small muted" data-testid="daily-brief-snapshot">
              Snapshot {state.snapshot.snapshotId.slice(0, 19)}… ·{" "}
              {snapshotSummary(state.snapshot)}
            </p>
          </div>
          <div className="market-actions daily-brief-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onGenerate("generate")}
              disabled={generating || killSwitchPaused}
              data-testid="daily-brief-generate"
            >
              {generating ? "Generating…" : "Generate AI Daily Brief"}
            </button>
          </div>
        </div>
      ) : (
        <div className="daily-brief-ready">
          <div className="daily-brief-title-row">
            <h3 className="daily-brief-title" data-testid="daily-brief-headline">
              {state.brief.title}
            </h3>
            <div className="daily-brief-badges">
              <span className="badge" data-testid="daily-brief-revision">
                Revision {state.brief.revision}
              </span>
              {state.brief.run.local ? (
                <span className="badge badge-up" data-testid="daily-brief-local">
                  Local-only
                </span>
              ) : (
                <span className="badge" data-testid="daily-brief-local">
                  BYOK provider
                </span>
              )}
            </div>
          </div>
          <dl
            className="daily-brief-meta small muted"
            data-testid="daily-brief-meta"
            data-provider={state.brief.run.provider}
            data-model={state.brief.run.model}
            data-mode={state.brief.run.mode}
            data-local={state.brief.run.local ? "true" : "false"}
            data-run-id={state.brief.run.runId}
            data-revision={String(state.brief.revision)}
            data-snapshot-hash={state.brief.snapshot.snapshotHash}
          >
            <div>
              <dt>Provider</dt>
              <dd>
                {state.brief.run.providerLabel} ({state.brief.run.provider}) ·{" "}
                {state.brief.run.model}
              </dd>
            </div>
            <div>
              <dt>Mode</dt>
              <dd>{modeLabel(state.brief.run.mode)}</dd>
            </div>
            <div>
              <dt>Run</dt>
              <dd className="mono">{state.brief.run.runId}</dd>
            </div>
            <div>
              <dt>Generated</dt>
              <dd>
                {formatUtcTimestamp(state.brief.updatedAt)}
                {state.brief.replacedAt === null
                  ? ""
                  : ` · replaced ${formatUtcTimestamp(state.brief.replacedAt)}`}
              </dd>
            </div>
            <div>
              <dt>Duration / usage</dt>
              <dd>
                {String(state.brief.run.durationMs)} ms ·{" "}
                {state.brief.run.usage.inputTokens === null
                  ? "tokens n/a"
                  : `${String(state.brief.run.usage.inputTokens)} in / ${
                      state.brief.run.usage.outputTokens === null
                        ? "n/a"
                        : String(state.brief.run.usage.outputTokens)
                    } out`}
              </dd>
            </div>
            <div>
              <dt>Snapshot</dt>
              <dd data-testid="daily-brief-snapshot">
                {state.snapshot.snapshotId.slice(0, 19)}… ·{" "}
                {snapshotSummary(state.snapshot)}
              </dd>
            </div>
          </dl>

          <div data-testid="daily-brief-markdown">
            <SafeMarkdown markdown={state.brief.markdown} />
          </div>

          <div className="daily-brief-details-grid">
            <BriefCitations brief={state.brief} />
            <BriefGaps brief={state.brief} />
          </div>

          <div className="market-actions daily-brief-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onGenerate("regenerate")}
              disabled={generating || killSwitchPaused}
              data-testid="daily-brief-regenerate"
            >
              {generating
                ? "Regenerating…"
                : "Regenerate / replace brief"}
            </button>
            <span className="small muted">
              Replacing keeps one active brief per validated snapshot and
              records the run in the Audit Log.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}

function describeLoadError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") {
      return "Cannot reach the Chartheart API to load the AI Daily Brief. Check that the app service is running, then retry.";
    }
    return error.message;
  }
  return "Cannot load the AI Daily Brief from the Chartheart API.";
}

function outcomeNotice(outcome: DailyBriefOutcome): string {
  if (outcome === "created") {
    return "AI Daily Brief generated and saved for the current snapshot.";
  }
  if (outcome === "replaced") {
    return "AI Daily Brief replaced for the current snapshot.";
  }
  return "Showing the existing AI Daily Brief for the current snapshot.";
}

export function DailyBriefCard({
  csrfToken,
  onRefreshSession,
  onNavigate,
  killSwitchPaused = false,
}: {
  readonly csrfToken?: string;
  readonly onRefreshSession: () => Promise<void>;
  readonly onNavigate?: (to: string) => void;
  readonly killSwitchPaused?: boolean;
}): ReactElement {
  const [state, setState] = useState<DailyBriefPanelState>({
    kind: "loading",
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<DailyBriefOutcome | null>(
    null,
  );
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    setState({ kind: "loading" });
    setActionError(null);
    const load = async (): Promise<void> => {
      try {
        const response = await fetchDailyBrief();
        if (disposed) {
          return;
        }
        if (response.status === "unavailable") {
          setState({ kind: "unavailable", reason: response.reason });
          return;
        }
        if (response.status === "empty") {
          setState({ kind: "empty", snapshot: response.snapshot });
          return;
        }
        setState({
          kind: "ready",
          snapshot: response.snapshot,
          brief: response.brief,
        });
      } catch (error) {
        if (disposed) {
          return;
        }
        if (error instanceof ApiError && error.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        setState({ kind: "error", message: describeLoadError(error) });
      }
    };
    void load();
    return () => {
      disposed = true;
    };
  }, [killSwitchPaused, onRefreshSession, reloadToken]);

  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  const runAction = useCallback(
    (action: "generate" | "regenerate") => {
      if (generating) {
        return;
      }
      if (csrfToken === undefined || csrfToken.length === 0) {
        setActionError(
          "The Admin session CSRF token is unavailable. Reload the page and sign in again.",
        );
        return;
      }
      setGenerating(true);
      setActionError(null);
      setNotice(null);
      void (async () => {
        try {
          const response = await generateDailyBrief(csrfToken, action);
          if (!mountedRef.current) {
            return;
          }
          setState({
            kind: "ready",
            snapshot: response.snapshot,
            brief: response.brief,
          });
          setLastOutcome(response.outcome);
          setNotice(outcomeNotice(response.outcome));
        } catch (error) {
          if (!mountedRef.current) {
            return;
          }
          if (error instanceof ApiError && error.code === "unauthenticated") {
            await onRefreshSession();
            return;
          }
          setActionError(
            error instanceof ApiError
              ? error.message
              : "Could not generate the AI Daily Brief. Check the provider settings and try again.",
          );
        } finally {
          if (mountedRef.current) {
            setGenerating(false);
          }
        }
      })();
    },
    [csrfToken, generating, onRefreshSession],
  );

  return (
    <DailyBriefPanel
      state={state}
      generating={generating}
      actionError={actionError}
      notice={notice}
      lastOutcome={lastOutcome}
      onRetry={retry}
      onGenerate={runAction}
      killSwitchPaused={killSwitchPaused}
      {...(onNavigate === undefined ? {} : { onNavigate })}
    />
  );
}
