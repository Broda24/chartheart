import { useCallback, useEffect, useState, type ReactElement } from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatMacroFrequency,
  formatMacroUnit,
  formatMacroValue,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import { fetchNewsCalendar } from "../api";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "../market-ui";
import type {
  NewsCalendarReleaseItem,
  NewsCalendarSnapshot,
} from "../news-calendar";

export type ChartNewsPanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly calendar: NewsCalendarSnapshot };

function ReleaseRow({
  release,
}: {
  readonly release: NewsCalendarReleaseItem;
}): ReactElement {
  const isGap = release.status === "gap";
  return (
    <li
      className="charts-news-release"
      data-testid={`chart-release-${release.id}`}
      data-status={release.status}
      data-source-id={release.sourceId}
      data-source-label={release.sourceLabel}
      data-raw-value={release.rawValue ?? ""}
      data-unit={release.unit}
      data-frequency={release.frequency}
      data-delay-tier={release.delayTier}
      data-freshness={release.freshness}
      data-key-state={release.keyState}
      data-release-date={release.releaseDate ?? ""}
      data-as-of={release.asOf ?? ""}
    >
      <div className="charts-news-release-head">
        <strong className="charts-news-title">{release.title}</strong>
        <span className="badge">{release.sourceLabel}</span>
      </div>
      {isGap ? (
        <p
          className="mp-gap small"
          role="status"
          data-testid={`chart-release-gap-${release.id}`}
        >
          {release.gap?.message ?? "No validated official release value is available."}
        </p>
      ) : (
        <p className="charts-news-release-value">
          <span
            className={tabularNumberClassName("mono")}
            data-testid={`chart-release-value-${release.id}`}
          >
            {formatMacroValue(release.rawValue ?? "", release.unit)}
          </span>{" "}
          <span className="small muted">
            {formatMacroUnit(release.unit)} ·{" "}
            {formatMacroFrequency(release.frequency)} ·{" "}
            {formatFreshnessLabel(release.freshness)} ·{" "}
            {formatDelayTierLabel(release.delayTier)}
          </span>
        </p>
      )}
      {release.placeholder === null ? null : (
        <p className="small muted" data-testid={`chart-release-placeholder-${release.id}`}>
          {release.placeholder}
        </p>
      )}
      <p className="charts-news-release-meta small muted">
        {release.releaseDate === null
          ? "Release date unavailable"
          : `Release date ${release.releaseDate}`}
        {release.asOf === null
          ? ""
          : ` · as of ${formatUtcTimestamp(release.asOf)}`}
        {release.link === null ? null : (
          <>
            {" · "}
            <a
              href={release.link}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`chart-release-link-${release.id}`}
            >
              Official source
            </a>
          </>
        )}
      </p>
    </li>
  );
}

export function ChartNewsPanelView({
  state,
  onRetry,
}: {
  readonly state: ChartNewsPanelState;
  readonly onRetry: () => void;
}): ReactElement {
  return (
    <section
      className="charts-panel-card"
      data-testid="chart-news-panel"
      data-state={state.kind}
      aria-label="News and official releases"
    >
      <div className="charts-side-panel-meta">
        <p className="small muted">
          Official source headlines and macro release calendar rendered as
          plain Untrusted Content with source attribution and explicit gaps.
        </p>
      </div>
      {state.kind === "loading" ? (
        <div
          className="charts-panel-empty"
          role="status"
          aria-live="polite"
          data-testid="chart-news-loading"
        >
          <span className="spinner" aria-hidden="true" /> Loading official news
          and release calendar…
          <p className="small muted">
            Dependency: Chartheart API /api/news/calendar and official sources.
          </p>
        </div>
      ) : state.kind === "error" ? (
        <div
          className="charts-panel-empty"
          role="alert"
          data-testid="chart-news-error"
        >
          <strong>News and release calendar unavailable</strong>
          <p>{state.message}</p>
          <p className="small muted">
            Dependency: Chartheart API /api/news/calendar and official Federal
            Reserve, Treasury, BLS and BEA sources.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-news-retry"
            onClick={onRetry}
          >
            Retry news calendar
          </button>
        </div>
      ) : state.calendar.news.length === 0 &&
        state.calendar.releases.length === 0 ? (
        <p
          className="charts-panel-empty small muted"
          role="status"
          data-testid="chart-news-empty"
        >
          No validated official news headlines or macro release items are
          available.
        </p>
      ) : (
        <div className="charts-news-body">
          {state.calendar.gaps.length > 0 ? (
            <p
              className="mp-gap small"
              role="status"
              data-testid="chart-news-gaps"
            >
              {state.calendar.gaps.map((gap) => gap.message).join(" · ")}
            </p>
          ) : null}
          {state.calendar.news.length === 0 ? null : (
            <ul className="charts-news-list" data-testid="chart-news-list">
              {state.calendar.news.map((item, index) => (
                <li
                  key={item.id}
                  className="charts-news-item"
                  data-testid={`chart-news-item-${String(index)}`}
                  data-news-id={item.id}
                  data-source-id={item.sourceId}
                  data-published-at={item.publishedAt ?? ""}
                  data-fetched-at={item.fetchedAt}
                >
                  <a
                    href={item.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="charts-news-link"
                    data-testid={`chart-news-link-${String(index)}`}
                  >
                    {item.title}
                  </a>
                  <p className="small muted">
                    {item.sourceLabel} ({item.sourceId})
                    {" · "}
                    {item.publishedAt === null
                      ? "Publication time unavailable"
                      : formatUtcTimestamp(item.publishedAt)}
                    {" · fetched "}
                    {formatUtcTimestamp(item.fetchedAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {state.calendar.releases.length === 0 ? null : (
            <ul
              className="charts-news-release-list"
              data-testid="chart-release-list"
            >
              {state.calendar.releases.map((release) => (
                <ReleaseRow key={release.id} release={release} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function ChartNewsPanel({
  onRefreshSession,
}: {
  readonly onRefreshSession?: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<ChartNewsPanelState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const calendar = await fetchNewsCalendar();
        if (!cancelled) {
          setState({ kind: "ready", calendar });
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        if (await refreshIfUnauthenticated(error, onRefreshSession)) {
          return;
        }
        setState({
          kind: "error",
          message: describeMarketError(
            error,
            "Cannot load the official news and release calendar.",
          ),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onRefreshSession, reloadToken]);

  return <ChartNewsPanelView state={state} onRetry={retry} />;
}
