import {
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from "react";
import { ApiError } from "../api";
import {
  decideQuantApproval,
  fetchQuantApproval,
  type QuantApprovalProof,
} from "./quant-api";
import type {
  BacktestResult,
  QuantApproval,
  QuantBacktest,
  QuantBacktestTrade,
  QuantStrategyPlan,
} from "./quant-types";

function statusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "Pending approval";
    case "approved":
      return "Approved · queued";
    case "denied":
      return "Denied";
    case "expired":
      return "Expired";
    case "consumed":
      return "Approved · consumed";
    case "failed":
      return "Failed";
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "succeeded":
      return "Succeeded";
    default:
      return status;
  }
}

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) {
    return "0:00";
  }
  const totalSeconds = Math.ceil(remainingMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes)}:${String(seconds).padStart(2, "0")}`;
}

function formatMetric(value: number | null, digits = 2): string {
  if (value === null) {
    return "n/a";
  }
  if (!Number.isFinite(value)) {
    return "n/a";
  }
  return value.toFixed(digits);
}

function formatMetricSigned(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) {
    return "n/a";
  }
  const fixed = value.toFixed(digits);
  return value > 0 ? `+${fixed}` : fixed;
}

function formatPriceNumber(value: string): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return value;
  }
  return numeric.toLocaleString("en-US", {
    maximumFractionDigits: 6,
    minimumFractionDigits: 0,
  });
}

function proofForPlan(plan: QuantStrategyPlan): QuantApprovalProof {
  return {
    planHash: plan.planHash,
    argsHash: plan.argsHash,
    runId: plan.runId,
    toolCallId: plan.toolCallId,
  };
}

function EquityCurveChart({ result }: { readonly result: BacktestResult }): ReactElement {
  const geometry = useMemo(() => {
    const points = result.equityCurve.map((point) => Number(point.equity));
    const finite = points.filter((value) => Number.isFinite(value));
    if (finite.length === 0) {
      return null;
    }
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const span = max - min;
    const width = 240;
    const height = 64;
    const step = points.length > 1 ? width / (points.length - 1) : 0;
    const coordinates = points.map((value, index) => {
      const x = points.length > 1 ? index * step : width / 2;
      const normalized = span === 0 ? 0.5 : (value - min) / span;
      const y = height - 4 - normalized * (height - 8);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    });
    return { coordinates, min, max, width, height };
  }, [result.equityCurve]);
  if (geometry === null) {
    return <p className="small muted">Equity curve unavailable.</p>;
  }
  return (
    <div className="quant-backtest-equity" data-testid="quant-backtest-equity" data-point-count={String(result.equityCurve.length)}>
      <svg
        viewBox={`0 0 ${String(geometry.width)} ${String(geometry.height)}`}
        role="img"
        aria-label={`Equity curve with ${String(result.equityCurve.length)} points from ${formatMetricNumber(geometry.min)} to ${formatMetricNumber(geometry.max)}`}
        preserveAspectRatio="none"
      >
        <polyline
          fill="none"
          stroke="var(--accent, #2962ff)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          points={geometry.coordinates.join(" ")}
        />
      </svg>
      <div className="quant-backtest-equity-meta small muted">
        <span>Start {result.equityCurve[0]?.equity ?? "n/a"}</span>
        <span>Low {formatMetricNumber(geometry.min)}</span>
        <span>High {formatMetricNumber(geometry.max)}</span>
        <span>End {result.equityCurve[result.equityCurve.length - 1]?.equity ?? "n/a"}</span>
      </div>
    </div>
  );
}

function formatMetricNumber(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "n/a";
}

function TradeLedgerTable({ result }: { readonly result: BacktestResult }): ReactElement {
  const shown = result.trades.slice(0, 50);
  return (
    <div className="quant-backtest-trades-wrap">
      <table className="quant-backtest-trades" data-testid="quant-backtest-trades">
        <caption className="small muted">
          Closed-trade ledger · showing {shown.length} of {result.trades.length} emitted trade
          {result.trades.length === 1 ? "" : "s"}
          {result.tradesTruncated
            ? ` (ledger capped at 9000 of ${String(result.totalClosedTrades)} closed trades)`
            : ""}
        </caption>
        <thead>
          <tr>
            <th scope="col">Side</th>
            <th scope="col">Entry</th>
            <th scope="col">Exit</th>
            <th scope="col">Qty</th>
            <th scope="col">P&amp;L</th>
            <th scope="col">P&amp;L %</th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((trade: QuantBacktestTrade) => (
            <tr
              key={trade.id}
              data-testid="quant-backtest-trade-row"
              data-trade-id={trade.id}
              data-trade-side={trade.side}
              data-trade-pnl={trade.pnl}
            >
              <td>{trade.side}</td>
              <td className="mono">
                {formatPriceNumber(trade.entryPrice)}
                <span className="quant-backtest-trade-time small muted">
                  {" "}
                  {new Date(trade.entryTimestampMs).toISOString()}
                </span>
              </td>
              <td className="mono">
                {formatPriceNumber(trade.exitPrice)}
                <span className="quant-backtest-trade-time small muted">
                  {" "}
                  {new Date(trade.exitTimestampMs).toISOString()}
                </span>
              </td>
              <td className="mono">{trade.quantity}</td>
              <td className="mono">{trade.pnl}</td>
              <td className="mono">{formatMetric(trade.pnlPercent)}</td>
              <td>{trade.reason ?? "strategy exit"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.trades.length === 0 ? (
        <p className="small muted" role="status">
          No closed trades were produced on this snapshot.
        </p>
      ) : null}
    </div>
  );
}

export function QuantBacktestCard({
  backtest,
  onShowMarkers,
}: {
  readonly backtest: QuantBacktest;
  readonly onShowMarkers?: (result: BacktestResult) => void;
}): ReactElement {
  const result = backtest.result;
  return (
    <section
      className="quant-backtest-card"
      aria-label="Server backtest result"
      data-testid="quant-backtest-card"
      data-backtest-id={backtest.id}
      data-backtest-status={backtest.status}
      data-approval-id={backtest.approvalId}
    >
      <div className="quant-plan-head">
        <h3 className="quant-section-title">
          Server backtest · authoritative · PineTS{" "}
          {result?.engine.version ?? "0.13.2"}
        </h3>
        <span
          className={
            backtest.status === "succeeded"
              ? "badge quant-tool-status-success"
              : backtest.status === "failed"
                ? "badge badge-down"
                : "badge"
          }
          data-testid="quant-backtest-status"
        >
          {statusLabel(backtest.status)}
        </span>
      </div>
      <p className="small muted" data-testid="quant-backtest-authoritative-note">
        Authoritative server backtest in the isolated pinets-worker sandbox.
        Browser Pine preview results are preview-only and are never mixed with
        this result.
      </p>
      {backtest.status === "queued" || backtest.status === "running" ? (
        <p
          className="small quant-backtest-running"
          role="status"
          aria-live="polite"
          data-testid="quant-backtest-running"
        >
          {backtest.status === "queued"
            ? "Queued in Postgres for the isolated pinets-worker sandbox (concurrency 1, 60 s timeout)…"
            : "Running in the isolated pinets-worker sandbox (concurrency 1, 60 s timeout)…"}
        </p>
      ) : null}
      {backtest.status === "failed" && backtest.error !== null ? (
        <p
          className="alert alert-error small"
          role="alert"
          data-testid="quant-backtest-error"
          data-error-code={backtest.error.code}
        >
          Backtest failed ({backtest.error.code}): {backtest.error.message}
        </p>
      ) : null}
      {backtest.status === "succeeded" && result !== null ? (
        <>
          <div
            className="quant-backtest-meta small muted"
            data-testid="quant-backtest-engine"
            data-engine-name={result.engine.name}
            data-engine-version={result.engine.version}
            data-engine-runtime={result.engine.runtime}
            data-engine-contract={String(result.engine.contractVersion)}
          >
            <span>
              Engine: {result.engine.name} {result.engine.version} ·{" "}
              {result.engine.runtime} · contract v
              {String(result.engine.contractVersion)}
            </span>
            <span data-testid="quant-backtest-snapshot" data-snapshot-hash={result.data.snapshotHash}>
              Snapshot {result.data.snapshotId.slice(0, 23)}… ·{" "}
              {result.data.barCount} bars · {result.data.sourceLabel} ·{" "}
              {result.data.earliestTimestampMs}–{result.data.latestTimestampMs}
            </span>
            <span>
              Capital {backtest.initialCapital} {result.data.currency} · cost{" "}
              {backtest.costModel.commissionPercent}% commission ·{" "}
              {backtest.costModel.slippageTicks} slippage ticks
            </span>
          </div>
          <dl className="quant-backtest-metrics" data-testid="quant-backtest-metrics">
            <div>
              <dt>Net profit</dt>
              <dd data-testid="quant-metric-net-profit" data-value={result.metrics.netProfit}>
                {result.metrics.netProfit} {result.data.currency}
              </dd>
            </div>
            <div>
              <dt>Gross profit</dt>
              <dd data-testid="quant-metric-gross-profit" data-value={result.metrics.grossProfit}>
                {result.metrics.grossProfit} {result.data.currency}
              </dd>
            </div>
            <div>
              <dt>Max drawdown</dt>
              <dd
                data-testid="quant-metric-max-drawdown"
                data-amount={result.metrics.maxDrawdown.amount}
                data-percent={String(result.metrics.maxDrawdown.percent)}
              >
                {result.metrics.maxDrawdown.amount} {result.data.currency} (
                {formatMetric(result.metrics.maxDrawdown.percent)}%)
              </dd>
            </div>
            <div>
              <dt>Win rate</dt>
              <dd data-testid="quant-metric-win-rate" data-value={result.metrics.winRate === null ? "" : String(result.metrics.winRate)}>
                {result.metrics.winRate === null
                  ? "n/a"
                  : `${formatMetric(result.metrics.winRate)}%`}
              </dd>
            </div>
            <div>
              <dt>Profit factor</dt>
              <dd data-testid="quant-metric-profit-factor" data-value={result.metrics.profitFactor === null ? "" : String(result.metrics.profitFactor)}>
                {formatMetric(result.metrics.profitFactor)}
              </dd>
            </div>
            <div>
              <dt>Sharpe</dt>
              <dd data-testid="quant-metric-sharpe" data-value={result.metrics.sharpe === null ? "" : String(result.metrics.sharpe)}>
                {formatMetric(result.metrics.sharpe, 4)}
              </dd>
            </div>
            <div>
              <dt>Sortino</dt>
              <dd data-testid="quant-metric-sortino" data-value={result.metrics.sortino === null ? "" : String(result.metrics.sortino)}>
                {formatMetric(result.metrics.sortino, 4)}
              </dd>
            </div>
            <div>
              <dt>CAGR</dt>
              <dd data-testid="quant-metric-cagr" data-value={result.metrics.cagrPercent === null ? "" : String(result.metrics.cagrPercent)}>
                {result.metrics.cagrPercent === null
                  ? "n/a"
                  : `${formatMetricSigned(result.metrics.cagrPercent)}%`}
              </dd>
            </div>
            <div>
              <dt>Final equity</dt>
              <dd data-testid="quant-metric-final-equity" data-value={result.metrics.finalEquity}>
                {result.metrics.finalEquity} {result.data.currency}
              </dd>
            </div>
            <div>
              <dt>Trades</dt>
              <dd data-testid="quant-metric-trade-count" data-value={String(result.metrics.totalTrades)}>
                {result.metrics.totalTrades} total · {result.metrics.winningTrades} win ·{" "}
                {result.metrics.losingTrades} loss
                {result.tradesTruncated ? " · ledger truncated" : ""}
              </dd>
            </div>
          </dl>
          <EquityCurveChart result={result} />
          {result.warnings.length > 0 ? (
            <div className="quant-backtest-warnings" data-testid="quant-backtest-warnings">
              <h4 className="quant-section-title">Warnings</h4>
              <ul>
                {result.warnings.map((warning, index) => (
                  <li key={`${String(index)}-${warning.slice(0, 24)}`} data-testid="quant-backtest-warning">
                    {warning}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <details className="quant-backtest-assumptions" data-testid="quant-backtest-assumptions">
            <summary>Assumptions and parity note</summary>
            <ul>
              {result.assumptions.map((assumption, index) => (
                <li key={`${String(index)}-${assumption.slice(0, 24)}`}>{assumption}</li>
              ))}
            </ul>
            <p className="small muted" data-testid="quant-backtest-parity-note">
              {result.parityNote}
            </p>
          </details>
          <p className="small muted" data-testid="quant-backtest-disclaimer">
            {result.disclaimer}
          </p>
          <TradeLedgerTable result={result} />
          {onShowMarkers === undefined ? null : (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="quant-backtest-show-markers"
              onClick={() => onShowMarkers(result)}
            >
              Show trade markers on chart
            </button>
          )}
        </>
      ) : null}
    </section>
  );
}

export interface QuantStrategyPlanCardProps {
  readonly plan: QuantStrategyPlan;
  readonly approval?: QuantApproval;
  readonly backtest?: QuantBacktest | null;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly onStrategyUpdate: (
    approval: QuantApproval,
    backtest: QuantBacktest | null,
  ) => void;
  readonly onShowMarkers?: (result: BacktestResult) => void;
}

export function QuantStrategyPlanCard({
  plan,
  approval: approvalProp,
  backtest = null,
  csrfToken,
  onRefreshSession,
  onStrategyUpdate,
  onShowMarkers,
}: QuantStrategyPlanCardProps): ReactElement {
  const approval = approvalProp ?? plan.approval;
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = approval.status === "pending";
  const remainingMs = Date.parse(approval.expiresAt) - now;
  const expired = pending && remainingMs <= 0;

  useEffect(() => {
    if (!pending) {
      return;
    }
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [pending]);

  const decide = async (decision: "approve" | "deny"): Promise<void> => {
    if (
      busy !== null ||
      csrfToken === undefined ||
      csrfToken.length === 0 ||
      expired ||
      !pending
    ) {
      return;
    }
    setBusy(decision);
    setError(null);
    try {
      const response = await decideQuantApproval(
        csrfToken,
        approval.id,
        decision,
        proofForPlan(plan),
      );
      onStrategyUpdate(response.approval, response.backtest);
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (caught.code === "unauthenticated") {
          await onRefreshSession?.();
          return;
        }
        setError(caught.message);
        if (
          caught.code === "approval_expired" ||
          caught.code === "approval_denied" ||
          caught.code === "approval_consumed" ||
          caught.code === "approval_failed" ||
          caught.code === "approval_already_decided"
        ) {
          try {
            const refreshed = await fetchQuantApproval(approval.id);
            onStrategyUpdate(refreshed.approval, refreshed.backtest);
          } catch {
            // The clear server error stays visible even if refresh fails.
          }
        }
      } else {
        setError("The approval decision could not be completed.");
      }
    } finally {
      setBusy(null);
    }
  };

  const parameters = Object.entries(plan.parameters);

  return (
    <section
      className="quant-strategy-card"
      aria-label="Pine strategy draft and approval plan"
      data-testid="quant-strategy-plan-card"
      data-plan-id={plan.planId}
      data-approval-id={approval.id}
      data-approval-status={approval.status}
      data-plan-hash={plan.planHash}
      data-expired={String(expired)}
    >
      <div className="quant-plan-head">
        <h3 className="quant-section-title">
          {plan.title} · Pine strategy draft
        </h3>
        <span
          className={
            approval.status === "denied" || approval.status === "failed" || approval.status === "expired"
              ? "badge badge-down"
              : approval.status === "approved" || approval.status === "consumed"
                ? "badge quant-tool-status-success"
                : "badge badge-warn"
          }
          data-testid="quant-strategy-approval-status"
        >
          {statusLabel(expired ? "expired" : approval.status)}
        </span>
      </div>
      <p className="small muted">{plan.summary}</p>
      <div className="quant-strategy-meta small muted">
        <span data-testid="quant-strategy-selection">
          {plan.symbol} · {plan.timeframe} · {plan.rangePreset}
        </span>
        <span>Snapshot {plan.snapshot.barCount} bars · {plan.snapshot.sourceLabel}</span>
        <span>Initial capital {plan.initialCapital} {plan.snapshot.currency}</span>
        <span>
          Cost {plan.costModel.commissionPercent}% commission ·{" "}
          {plan.costModel.slippageTicks} slippage ticks
        </span>
      </div>
      {parameters.length > 0 ? (
        <dl className="quant-strategy-parameters" data-testid="quant-strategy-parameters">
          {parameters.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className="mono">{String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="small muted" data-testid="quant-strategy-parameters">
          No input parameters.
        </p>
      )}
      <div
        className="quant-strategy-hashes small muted"
        data-testid="quant-strategy-hash"
        data-plan-hash={plan.planHash}
        data-args-hash={plan.argsHash}
        data-snapshot-hash={plan.snapshot.snapshotHash}
      >
        <span className="mono">Plan hash {plan.planHash}</span>
        <span className="mono">Snapshot {plan.snapshot.snapshotHash.slice(0, 16)}…</span>
      </div>
      <pre className="quant-strategy-code" data-testid="quant-strategy-code" tabIndex={0}>
        <code>{plan.code}</code>
      </pre>
      {pending && !expired ? (
        <p
          className="small quant-strategy-expiry"
          role="status"
          data-testid="quant-strategy-expiry"
          data-expires-at={approval.expiresAt}
        >
          One-time approval bound to this plan hash · expires in{" "}
          <span className="mono" data-testid="quant-strategy-countdown">
            {formatCountdown(remainingMs)}
          </span>
        </p>
      ) : pending && expired ? (
        <p
          className="alert alert-warn small"
          role="status"
          data-testid="quant-strategy-expired"
        >
          Approval expired. No backtest was queued; request a fresh strategy
          draft to review a new plan hash.
        </p>
      ) : approval.status === "denied" ? (
        <p className="small muted" role="status" data-testid="quant-strategy-denied">
          Approval denied by the Admin. No backtest was queued and the approval
          cannot be reused.
        </p>
      ) : approval.status === "expired" ? (
        <p className="alert alert-warn small" role="status" data-testid="quant-strategy-expired">
          Approval expired before a decision. Request a fresh strategy draft.
        </p>
      ) : approval.status === "failed" ? (
        <p className="alert alert-error small" role="status" data-testid="quant-strategy-failed">
          Approval belongs to a failed backtest and cannot be reused.
        </p>
      ) : (
        <p className="small muted" role="status" data-testid="quant-strategy-approved">
          Explicit approval recorded for this plan hash. The approval is
          single-use and bound to this Admin session, run and tool call.
        </p>
      )}
      {pending && !expired ? (
        <div className="quant-strategy-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="quant-strategy-approve"
            disabled={
              busy !== null ||
              csrfToken === undefined ||
              csrfToken.length === 0
            }
            onClick={() => void decide("approve")}
          >
            {busy === "approve" ? "Approving…" : "Approve & run backtest"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="quant-strategy-deny"
            disabled={
              busy !== null ||
              csrfToken === undefined ||
              csrfToken.length === 0
            }
            onClick={() => void decide("deny")}
          >
            {busy === "deny" ? "Denying…" : "Deny"}
          </button>
        </div>
      ) : null}
      {error === null ? null : (
        <p
          className="alert alert-error small"
          role="alert"
          data-testid="quant-strategy-action-error"
        >
          {error}
        </p>
      )}
      {backtest === null ? null : (
        <QuantBacktestCard
          backtest={backtest}
          {...(onShowMarkers === undefined ? {} : { onShowMarkers })}
        />
      )}
    </section>
  );
}
