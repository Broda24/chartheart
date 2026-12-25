import {
  useCallback,
  useEffect,
  useState,
  type ReactElement,
} from "react";
import {
  formatFreshnessLabel,
  formatMacroFrequency,
  formatMacroUnit,
  formatMacroValue,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import { ApiError, fetchMacroRegime } from "./api";
import type { MacroGap, MacroRegimeSnapshot } from "./macro";

export type RegimeCardState =
  | { readonly kind: "loading" }
  | { readonly kind: "load_error"; readonly message: string }
  | { readonly kind: "ready"; readonly snapshot: MacroRegimeSnapshot };

function clampScore(score: number): number {
  return Math.max(0, Math.min(100, score));
}

function gaugePoint(score: number, radius: number): readonly [number, number] {
  const angle = Math.PI * (1 - clampScore(score) / 100);
  return [84 + radius * Math.cos(angle), 74 - radius * Math.sin(angle)];
}

function gaugeArc(start: number, end: number, radius = 58): string {
  const startPoint = gaugePoint(start, radius);
  const endPoint = gaugePoint(end, radius);
  return `M${startPoint[0].toFixed(2)} ${startPoint[1].toFixed(2)} A${radius} ${radius} 0 0 1 ${endPoint[0].toFixed(2)} ${endPoint[1].toFixed(2)}`;
}

function RegimeGauge({
  score,
  label,
}: {
  readonly score: number;
  readonly label: string;
}): ReactElement {
  const needle = gaugePoint(score, 40);
  const tip = gaugePoint(score, 58);
  return (
    <svg
      className="gauge-svg"
      viewBox="0 0 168 102"
      role="img"
      aria-label={`Macro regime score ${score} out of 100: ${label}`}
      data-testid="regime-gauge"
      data-score={score}
    >
      <path
        d={gaugeArc(0, 100)}
        fill="none"
        stroke="var(--line)"
        strokeWidth="9"
      />
      <path
        d={gaugeArc(0, 33)}
        fill="none"
        stroke="var(--down)"
        strokeWidth="9"
      />
      <path
        d={gaugeArc(35, 65)}
        fill="none"
        stroke="var(--warn)"
        strokeWidth="9"
      />
      <path
        d={gaugeArc(67, 100)}
        fill="none"
        stroke="var(--up)"
        strokeWidth="9"
      />
      <line
        x1="84"
        y1="74"
        x2={needle[0].toFixed(2)}
        y2={needle[1].toFixed(2)}
        stroke="var(--text-strong)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle
        cx="84"
        cy="74"
        r="4.5"
        fill="var(--text-strong)"
        stroke="var(--panel)"
        strokeWidth="1.6"
      />
      <circle
        cx={tip[0].toFixed(2)}
        cy={tip[1].toFixed(2)}
        r="5"
        fill="var(--panel)"
        stroke="var(--text-strong)"
        strokeWidth="2"
      />
      <text
        x="24"
        y="99"
        textAnchor="middle"
        fill="var(--down)"
        fontSize="7.6"
        fontWeight="700"
        letterSpacing=".05em"
        fontFamily="var(--mono)"
      >
        RISK-OFF
      </text>
      <text
        x="144"
        y="99"
        textAnchor="middle"
        fill="var(--up)"
        fontSize="7.6"
        fontWeight="700"
        letterSpacing=".05em"
        fontFamily="var(--mono)"
      >
        RISK-ON
      </text>
    </svg>
  );
}

function GapList({
  gaps,
  testId,
}: {
  readonly gaps: readonly MacroGap[];
  readonly testId: string;
}): ReactElement {
  return (
    <div className="regime-gaps" data-testid={testId}>
      <div className="regime-section-title">Data gaps</div>
      <ul className="regime-gap-list">
        {gaps.map((gap, index) => (
          <li
            key={`${gap.code}-${gap.sourceId ?? "global"}-${gap.inputId ?? ""}-${String(index)}`}
            data-testid="regime-gap"
            data-gap-code={gap.code}
            data-source-id={gap.sourceId ?? ""}
            data-input-id={gap.inputId ?? ""}
          >
            {gap.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReadingsSection({
  snapshot,
}: {
  readonly snapshot: MacroRegimeSnapshot;
}): ReactElement {
  return (
    <div className="regime-readings" data-testid="regime-readings">
      <div className="regime-section-title">
        Official macro &amp; sentiment readings
      </div>
      <div className="regime-reading-grid">
        {snapshot.readings.map((reading) => (
          <article
            key={reading.id}
            className={`regime-reading regime-reading-${reading.status}`}
            data-testid={`regime-reading-${reading.id}`}
            data-status={reading.status}
            data-value={reading.rawValue ?? ""}
            data-source={reading.sourceId}
            data-frequency={reading.frequency}
            data-as-of={reading.asOf ?? ""}
            data-gap-code={reading.gap?.code ?? ""}
          >
            <div className="regime-reading-head">
              <span className="regime-reading-label">{reading.label}</span>
              <span
                className={tabularNumberClassName("regime-reading-value")}
                data-testid={`regime-reading-${reading.id}-value`}
              >
                {reading.status === "available" && reading.rawValue !== null
                  ? formatMacroValue(reading.rawValue, reading.unit)
                  : "Gap"}
              </span>
            </div>
            <div className="regime-reading-meta small muted">
              <span data-testid={`regime-reading-${reading.id}-source`}>
                {reading.sourceLabel}
                {reading.seriesId === null ? "" : ` · ${reading.seriesId}`}
              </span>
              <span data-testid={`regime-reading-${reading.id}-unit`}>
                {formatMacroUnit(reading.unit)}
              </span>
              <span data-testid={`regime-reading-${reading.id}-frequency`}>
                {formatMacroFrequency(reading.frequency)}
              </span>
              <span data-testid={`regime-reading-${reading.id}-as-of`}>
                {reading.asOf === null
                  ? "No as-of date"
                  : `As of ${formatUtcTimestamp(reading.asOf)}`}
              </span>
              {reading.releaseDate === null ? null : (
                <span data-testid={`regime-reading-${reading.id}-release-date`}>
                  Release {reading.releaseDate}
                </span>
              )}
              <span
                className="badge regime-freshness-badge"
                data-testid={`regime-reading-${reading.id}-freshness`}
              >
                {formatFreshnessLabel(reading.freshness)}
              </span>
            </div>
            {reading.note === null ? null : (
              <p className="small muted regime-note">{reading.note}</p>
            )}
            {reading.gap === null ? null : (
              <p
                className="regime-gap-inline"
                data-testid={`regime-reading-${reading.id}-gap`}
              >
                {reading.gap.message}
              </p>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}

function ReleasesSection({
  releases,
}: {
  readonly releases: MacroRegimeSnapshot["releases"];
}): ReactElement {
  return (
    <div className="regime-releases" data-testid="regime-releases">
      <div className="regime-section-title">Official releases</div>
      {releases.length === 0 ? (
        <p className="small muted" data-testid="regime-releases-empty">
          No validated official releases are available. Check the release feed
          gap above.
        </p>
      ) : (
        <ul className="regime-release-list">
          {releases.map((release, index) => (
            <li
              key={`${release.link}-${String(index)}`}
              data-testid={`regime-release-${String(index)}`}
            >
              <a
                href={release.link}
                target="_blank"
                rel="noreferrer noopener"
              >
                {release.title}
              </a>
              <div className="small muted">
                {release.sourceLabel}
                {release.publishedAt === null
                  ? " · date unavailable"
                  : ` · ${formatUtcTimestamp(release.publishedAt)}`}
                {" · "}fetched {formatUtcTimestamp(release.fetchedAt)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface RegimeCardPanelProps {
  readonly state: RegimeCardState;
  readonly onRetry: () => void;
}

export function RegimeCardPanel({
  state,
  onRetry,
}: RegimeCardPanelProps): ReactElement {
  if (state.kind === "loading") {
    return (
      <section
        className="card regime-card"
        aria-labelledby="regime-title"
        data-testid="regime-card"
        data-status="loading"
      >
        <div className="card-head">
          <h2 id="regime-title" className="card-title">
            Macro-Regime Score
          </h2>
          <span className="badge">Rule set pending</span>
        </div>
        <div className="regime-body">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="regime-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading macro-regime inputs…</p>
            <p className="small muted">
              Waiting for validated official macro, sentiment and release data
              from the Chartheart API.
            </p>
            <p className="small muted">
              Dependency: Chartheart API /api/macro/regime.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (state.kind === "load_error") {
    return (
      <section
        className="card regime-card"
        aria-labelledby="regime-title"
        data-testid="regime-card"
        data-status="error"
      >
        <div className="card-head">
          <h2 id="regime-title" className="card-title">
            Macro-Regime Score
          </h2>
          <span className="badge badge-down">Unavailable</span>
        </div>
        <div className="regime-body">
          <div
            className="market-state"
            role="alert"
            data-testid="regime-error"
          >
            <h3 className="market-state-title">Macro regime unavailable</h3>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API /api/macro/regime. No score is
              displayed when the server snapshot cannot be loaded.
            </p>
          </div>
          <div className="market-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRetry}
              data-testid="regime-retry"
            >
              Retry macro regime
            </button>
          </div>
        </div>
      </section>
    );
  }

  const { snapshot } = state;
  const { ruleSet, coverage } = snapshot;
  if (
    snapshot.status === "unavailable" ||
    snapshot.score === null ||
    snapshot.label === null ||
    snapshot.labelId === null
  ) {
    return (
      <section
        className="card regime-card"
        aria-labelledby="regime-title"
        data-testid="regime-card"
        data-status="unavailable"
        data-rule-set-version={ruleSet.version}
        data-coverage-inputs={coverage.availableInputs}
        data-snapshot-id={snapshot.snapshotId}
      >
        <div className="card-head">
          <h2 id="regime-title" className="card-title">
            Macro-Regime Score
          </h2>
          <div className="regime-badges">
            <span
              className="badge"
              data-testid="regime-rule-set-version"
            >
              Rule set v{ruleSet.version}
            </span>
            <span className="badge badge-warn" data-testid="regime-coverage">
              {coverage.availableInputs} / {coverage.totalInputs} inputs
            </span>
          </div>
        </div>
        <div className="regime-body">
          <div
            className="market-state"
            role="status"
            aria-live="polite"
            data-testid="regime-empty"
          >
            <h3 className="market-state-title">
              No validated macro-regime inputs available
            </h3>
            <p>
              The deterministic score is withheld until at least one validated
              input is available. No placeholder score is shown.
            </p>
            <p className="small muted">
              Dependency: official macro, sentiment and release sources via
              Chartheart API /api/macro/regime.
            </p>
          </div>
          {snapshot.gaps.length > 0 ? (
            <GapList gaps={snapshot.gaps} testId="regime-gaps" />
          ) : null}
          <ReadingsSection snapshot={snapshot} />
          <ReleasesSection releases={snapshot.releases} />
          <div className="market-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRetry}
              data-testid="regime-retry"
            >
              Refresh macro regime
            </button>
          </div>
        </div>
      </section>
    );
  }

  const score = snapshot.score;
  const label = snapshot.label;
  const labelTone =
    snapshot.labelId === "risk_on"
      ? "badge-up"
      : snapshot.labelId === "risk_off"
        ? "badge-down"
        : "badge-warn";

  return (
    <section
      className="card regime-card"
      aria-labelledby="regime-title"
      data-testid="regime-card"
      data-status={snapshot.status}
      data-score={score}
      data-label-id={snapshot.labelId}
      data-rule-set-version={ruleSet.version}
      data-coverage-inputs={coverage.availableInputs}
      data-coverage-weight={coverage.availableWeight}
      data-snapshot-id={snapshot.snapshotId}
    >
      <div className="card-head">
        <h2 id="regime-title" className="card-title">
          Macro-Regime Score
        </h2>
        <div className="regime-badges">
          <span className="badge" data-testid="regime-rule-set-version">
            Rule set v{ruleSet.version}
          </span>
          <span
            className={
              coverage.complete
                ? "badge badge-up"
                : "badge badge-warn"
            }
            data-testid="regime-coverage"
          >
            {coverage.availableInputs} / {coverage.totalInputs} inputs ·{" "}
            {coverage.availableWeight}% weight
          </span>
        </div>
      </div>
      <div className="regime-body">
        <div className="regime-top">
          <div className="gauge-box">
            <RegimeGauge score={score} label={label} />
            <div
              className={tabularNumberClassName("gauge-num")}
              data-testid="regime-score"
              data-score={score}
            >
              {score}
            </div>
            <div className="gauge-of">out of 100</div>
          </div>
          <div className="regime-copy">
            <div className="regime-badges">
              <span
                className={`badge ${labelTone} regime-label`}
                data-testid="regime-label"
                data-label-id={snapshot.labelId}
              >
                {label}
              </span>
              <span className="badge" data-testid="regime-status-badge">
                {snapshot.status === "complete"
                  ? "Complete inputs"
                  : "Partial coverage"}
              </span>
            </div>
            <h3 data-testid="regime-headline">Macro regime: {label}</h3>
            <p>
              Deterministic weighted score from {coverage.availableInputs} of{" "}
              {coverage.totalInputs} validated inputs, normalised across{" "}
              {coverage.availableWeight}% available weight. Missing inputs are
              excluded and shown as gaps — no model weighting or invented
              values. Works with zero AI configured.
            </p>
          </div>
        </div>

        <div className="regime-inputs" data-testid="regime-inputs">
          <div className="regime-section-title">
            Inputs, weights and sources
          </div>
          <ul className="regime-input-list">
            {snapshot.inputs.map((input) => (
              <li
                key={input.id}
                className={`regime-input regime-input-${input.status}`}
                data-testid={`regime-input-${input.id}`}
                data-input-id={input.id}
                data-status={input.status}
                data-weight={input.weight}
                data-value={input.rawValue ?? ""}
                data-per-input-score={input.perInputScore ?? ""}
                data-source={input.sourceId}
                data-frequency={input.frequency}
                data-as-of={input.asOf ?? ""}
                data-release-date={input.releaseDate ?? ""}
                data-gap-code={input.gap?.code ?? ""}
              >
                <div className="regime-input-head">
                  <span className="regime-input-label">{input.label}</span>
                  <span
                    className="badge regime-input-weight"
                    data-testid={`regime-input-${input.id}-weight`}
                  >
                    Weight {input.weight}%
                  </span>
                  <span
                    className={tabularNumberClassName(
                      `regime-input-value ${
                        input.status === "gap" ? "regime-value-gap" : ""
                      }`,
                    )}
                    data-testid={`regime-input-${input.id}-value`}
                    data-raw-value={input.rawValue ?? ""}
                  >
                    {input.status === "available" && input.rawValue !== null
                      ? formatMacroValue(input.rawValue, input.unit)
                      : "Gap"}
                  </span>
                </div>
                <div className="regime-input-mid">
                  <div className="regime-input-bar" aria-hidden="true">
                    <div
                      className={
                        input.status === "available"
                          ? "regime-input-fill"
                          : "regime-input-fill regime-input-fill-gap"
                      }
                      style={{
                        width: `${String(input.perInputScore ?? 0)}%`,
                      }}
                    />
                  </div>
                  <span
                    className="regime-input-score mono"
                    data-testid={`regime-input-${input.id}-score`}
                  >
                    {input.status === "available" &&
                    input.perInputScore !== null
                      ? `Score ${String(input.perInputScore)}`
                      : "No score (gap)"}
                  </span>
                </div>
                <div className="regime-input-meta small muted">
                  <span data-testid={`regime-input-${input.id}-source`}>
                    {input.sourceLabel}
                    {input.seriesId === null ? "" : ` · ${input.seriesId}`}
                  </span>
                  <span data-testid={`regime-input-${input.id}-unit`}>
                    {formatMacroUnit(input.unit)}
                  </span>
                  <span data-testid={`regime-input-${input.id}-frequency`}>
                    {formatMacroFrequency(input.frequency)}
                  </span>
                  <span data-testid={`regime-input-${input.id}-as-of`}>
                    {input.asOf === null
                      ? "No as-of date"
                      : `As of ${formatUtcTimestamp(input.asOf)}`}
                  </span>
                  {input.releaseDate === null ? null : (
                    <span
                      data-testid={`regime-input-${input.id}-release-date`}
                    >
                      Release {input.releaseDate}
                    </span>
                  )}
                  <span
                    className="badge regime-freshness-badge"
                    data-testid={`regime-input-${input.id}-freshness`}
                  >
                    {formatFreshnessLabel(input.freshness)}
                  </span>
                </div>
                <p className="regime-input-rule small muted">
                  {input.ruleNote}
                </p>
                {input.gap === null ? null : (
                  <p
                    className="regime-gap-inline"
                    data-testid={`regime-input-${input.id}-gap`}
                  >
                    {input.gap.message}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>

        {snapshot.gaps.length > 0 ? (
          <GapList gaps={snapshot.gaps} testId="regime-gaps" />
        ) : null}
        <ReadingsSection snapshot={snapshot} />
        <ReleasesSection releases={snapshot.releases} />
      </div>
      <div className="card-foot regime-foot">
        <span>
          Deterministic rule set v{ruleSet.version} · Quant explains, never
          overrides · snapshot {snapshot.snapshotId.slice(0, 19)}…
        </span>
        <span className="mono">
          Computed {formatUtcTimestamp(snapshot.computedAt)}
        </span>
      </div>
    </section>
  );
}

export function RegimeCard({
  onRefreshSession,
}: {
  readonly onRefreshSession: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<RegimeCardState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let disposed = false;
    const load = async (): Promise<void> => {
      setState({ kind: "loading" });
      try {
        const snapshot = await fetchMacroRegime();
        if (!disposed) {
          setState({ kind: "ready", snapshot });
        }
      } catch (error) {
        if (disposed) {
          return;
        }
        if (error instanceof ApiError && error.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        const message =
          error instanceof ApiError && error.code === "network_error"
            ? "Cannot reach the Chartheart API to load the macro-regime snapshot. Check that the app service is running, then retry."
            : error instanceof Error
              ? error.message
              : "Cannot load the macro-regime snapshot.";
        setState({ kind: "load_error", message });
      }
    };
    void load();
    return () => {
      disposed = true;
    };
  }, [onRefreshSession, reloadToken]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((token) => token + 1);
  }, []);

  return <RegimeCardPanel state={state} onRetry={retry} />;
}
