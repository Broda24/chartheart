import { useEffect, useState, type ReactElement } from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatMacroFrequency,
  formatMacroUnit,
  formatMacroValue,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import { fetchNewsCalendar } from "./api";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "./market-ui";
import type {
  NewsCalendarGap,
  NewsCalendarKeyState,
  NewsCalendarReleaseItem,
  NewsCalendarSnapshot,
  NewsCalendarSourceStatus,
  NewsCalendarSourceStatusState,
} from "./news-calendar";

export type NewsCalendarState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly calendar: NewsCalendarSnapshot };

const SOURCE_STATUS_LABELS: Readonly<
  Record<NewsCalendarSourceStatusState, string>
> = {
  available: "Available",
  stale: "Stale / cached",
  key_missing: "Key missing",
  unavailable: "Unavailable",
};

const KEY_STATE_LABELS: Readonly<Record<NewsCalendarKeyState, string>> = {
  not_required: "No key required",
  configured: "Key configured",
  optional_key_missing: "Optional key missing",
  key_missing: "Key missing",
};

function sourceStatusBadgeClass(
  status: NewsCalendarSourceStatusState,
): string {
  switch (status) {
    case "available":
      return "badge badge-up";
    case "stale":
      return "badge badge-warn";
    case "key_missing":
      return "badge badge-warn";
    case "unavailable":
      return "badge badge-down";
  }
}

function keyStateBadgeClass(keyState: NewsCalendarKeyState): string {
  switch (keyState) {
    case "not_required":
      return "badge";
    case "configured":
      return "badge badge-up";
    case "optional_key_missing":
      return "badge badge-warn";
    case "key_missing":
      return "badge badge-warn";
  }
}

function freshnessBadgeClass(
  freshness: NewsCalendarReleaseItem["freshness"],
): string {
  switch (freshness) {
    case "live":
      return "badge badge-up";
    case "stale":
      return "badge badge-down";
    case "delayed":
    case "cached":
      return "badge badge-warn";
    case "missing":
      return "badge";
  }
}

function SourceCard({
  source,
}: {
  readonly source: NewsCalendarSourceStatus;
}): ReactElement {
  return (
    <article
      className={`nc-source nc-source-${source.status}`}
      data-testid={`news-source-${source.id}`}
      data-source-id={source.id}
      data-status={source.status}
      data-key-state={source.keyState}
      data-item-count={source.itemCount}
      data-fetched-at={source.fetchedAt ?? ""}
    >
      <header className="nc-source-head">
        <h3 className="nc-source-name">{source.label}</h3>
        <span
          className={sourceStatusBadgeClass(source.status)}
          data-testid={`news-source-status-${source.id}`}
        >
          {SOURCE_STATUS_LABELS[source.status]}
        </span>
      </header>
      <div className="nc-source-meta small muted">
        <span>
          {source.category === "official_news"
            ? "Official news feed"
            : "Official macro releases"}
        </span>
        {" · "}
        <span
          className={keyStateBadgeClass(source.keyState)}
          data-testid={`news-source-key-state-${source.id}`}
        >
          {KEY_STATE_LABELS[source.keyState]}
        </span>
        {" · "}
        <span data-testid={`news-source-count-${source.id}`}>
          {source.itemCount} {source.itemCount === 1 ? "item" : "items"}
        </span>
      </div>
      {source.placeholder === null ? null : (
        <p
          className="nc-placeholder"
          role="status"
          data-testid={`news-source-placeholder-${source.id}`}
        >
          {source.placeholder}
        </p>
      )}
      <div className="nc-source-foot small muted">
        <a
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`news-source-link-${source.id}`}
        >
          Official source page
        </a>
        {source.fetchedAt === null ? (
          <span data-testid={`news-source-fetched-${source.id}`}>
            No validated fetch timestamp
          </span>
        ) : (
          <span data-testid={`news-source-fetched-${source.id}`}>
            Fetched{" "}
            <time dateTime={source.fetchedAt}>
              {formatUtcTimestamp(source.fetchedAt)}
            </time>
          </span>
        )}
      </div>
    </article>
  );
}

function ReleaseItem({
  release,
}: {
  readonly release: NewsCalendarReleaseItem;
}): ReactElement {
  const isGap = release.status === "gap";
  return (
    <li
      className={`nc-release nc-release-${release.status}`}
      data-testid={`release-item-${release.id}`}
      data-release-id={release.id}
      data-status={release.status}
      data-source-id={release.sourceId}
      data-source-label={release.sourceLabel}
      data-release-date={release.releaseDate ?? ""}
      data-as-of={release.asOf ?? ""}
      data-fetched-at={release.fetchedAt ?? ""}
      data-raw-value={release.rawValue ?? ""}
      data-unit={release.unit}
      data-frequency={release.frequency}
      data-delay-tier={release.delayTier}
      data-freshness={release.freshness}
      data-key-state={release.keyState}
      data-gap-code={release.gap?.code ?? ""}
    >
      <div className="nc-release-head">
        <div className="nc-release-heading">
          <h4 className="nc-release-title">{release.title}</h4>
          <span className="small muted">
            {release.sourceLabel} ({release.sourceId})
          </span>
        </div>
        <div className="nc-release-badges">
          <span className={keyStateBadgeClass(release.keyState)}>
            {KEY_STATE_LABELS[release.keyState]}
          </span>
          {isGap ? (
            <span className="badge badge-warn">Gap</span>
          ) : (
            <span
              className={freshnessBadgeClass(release.freshness)}
              data-testid={`release-freshness-${release.id}`}
            >
              {formatFreshnessLabel(release.freshness)}
            </span>
          )}
        </div>
      </div>

      {isGap ? (
        <p
          className="mp-gap"
          role="status"
          data-testid={`release-gap-${release.id}`}
        >
          {release.gap?.message ??
            "No validated official release value is available."}
        </p>
      ) : (
        <div className="nc-release-value-row">
          <span
            className={tabularNumberClassName("nc-release-value mono")}
            data-testid={`release-value-${release.id}`}
          >
            {formatMacroValue(release.rawValue ?? "", release.unit)}
          </span>
          <span className="small muted">
            {formatMacroUnit(release.unit)} ·{" "}
            {formatMacroFrequency(release.frequency)}
          </span>
        </div>
      )}

      {release.placeholder === null ? null : (
        <p
          className="nc-placeholder small"
          role="status"
          data-testid={`release-key-placeholder-${release.id}`}
        >
          {release.placeholder}
        </p>
      )}

      <p className="nc-release-details small muted">{release.details}</p>

      <dl className="nc-release-meta small">
        <div>
          <dt>Release date</dt>
          <dd data-testid={`release-date-${release.id}`}>
            {release.releaseDate === null ? (
              "No validated release date"
            ) : (
              <time dateTime={release.releaseDate}>{release.releaseDate}</time>
            )}
          </dd>
        </div>
        <div>
          <dt>As of</dt>
          <dd data-testid={`release-as-of-${release.id}`}>
            {release.asOf === null
              ? "Unavailable"
              : formatUtcTimestamp(release.asOf)}
          </dd>
        </div>
        <div>
          <dt>Fetched</dt>
          <dd data-testid={`release-fetched-${release.id}`}>
            {release.fetchedAt === null
              ? "Unavailable"
              : formatUtcTimestamp(release.fetchedAt)}
          </dd>
        </div>
        <div>
          <dt>Series / frequency / delay</dt>
          <dd data-testid={`release-series-${release.id}`}>
            {release.seriesId ?? "No series id"} ·{" "}
            {formatMacroFrequency(release.frequency)} ·{" "}
            {formatDelayTierLabel(release.delayTier)}
          </dd>
        </div>
      </dl>

      {release.note === null ? null : (
        <p
          className="nc-release-note small muted"
          data-testid={`release-note-${release.id}`}
        >
          {release.note}
        </p>
      )}

      {release.link === null ? null : (
        <a
          className="small"
          href={release.link}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`release-link-${release.id}`}
        >
          Official {release.sourceLabel} release page
        </a>
      )}
    </li>
  );
}

function GapList({
  gaps,
}: {
  readonly gaps: readonly NewsCalendarGap[];
}): ReactElement {
  return (
    <div className="nc-gaps" data-testid="news-calendar-gaps">
      <div className="regime-section-title">
        Data gaps, key placeholders and source issues
      </div>
      <ul className="regime-gap-list">
        {gaps.map((gap, index) => (
          <li
            key={`${gap.code}-${gap.sourceId ?? "source"}-${gap.itemId ?? String(index)}-${String(index)}`}
            data-testid="news-gap"
            data-gap-code={gap.code}
            data-source-id={gap.sourceId ?? ""}
            data-item-id={gap.itemId ?? ""}
          >
            {gap.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface NewsCalendarPanelProps {
  readonly state: NewsCalendarState;
  readonly onRetry: () => void;
}

export function NewsCalendarPanel({
  state,
  onRetry,
}: NewsCalendarPanelProps): ReactElement {
  if (state.kind === "loading") {
    return (
      <section
        className="mp-section news-calendar-section"
        aria-labelledby="news-calendar-title"
        data-testid="news-calendar"
        data-state="loading"
      >
        <div className="mp-section-head">
          <div>
            <span className="eyebrow">Official sources · AI not required</span>
            <h2 id="news-calendar-title" className="mp-section-title">
              Official news &amp; release calendar
            </h2>
            <p className="muted small">
              Official Federal Reserve news and validated macro release dates
              with explicit BLS/BEA key-missing placeholders.
            </p>
          </div>
        </div>
        <div className="card mp-section-card">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="news-calendar-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading official news and macro release calendar…</p>
            <p className="small muted">
              Dependency: Chartheart API /api/news/calendar, official Federal
              Reserve RSS and official macro sources (Treasury, Fed H.10, BLS
              and BEA).
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (state.kind === "error") {
    return (
      <section
        className="mp-section news-calendar-section"
        aria-labelledby="news-calendar-title"
        data-testid="news-calendar"
        data-state="error"
      >
        <div className="mp-section-head">
          <div>
            <span className="eyebrow">Official sources · AI not required</span>
            <h2 id="news-calendar-title" className="mp-section-title">
              Official news &amp; release calendar
            </h2>
          </div>
        </div>
        <div className="card mp-section-card">
          <div
            className="market-state"
            role="alert"
            data-testid="news-calendar-error"
          >
            <h3 className="market-state-title">
              News and release calendar unavailable
            </h3>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API /api/news/calendar and official
              Federal Reserve RSS, Treasury, Fed H.10, BLS and BEA sources. No
              placeholder events or values are invented.
            </p>
            <div className="market-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onRetry}
                data-testid="news-calendar-retry"
              >
                Retry official news
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const { calendar } = state;
  return (
    <section
      className="mp-section news-calendar-section"
      aria-labelledby="news-calendar-title"
      data-testid="news-calendar"
      data-state="ready"
      data-snapshot-id={calendar.snapshotId}
      data-news-count={calendar.news.length}
      data-release-count={calendar.releases.length}
      data-source-count={calendar.sources.length}
      data-gap-count={calendar.gaps.length}
    >
      <div className="mp-section-head">
        <div>
          <span className="eyebrow">Official sources · AI not required</span>
          <h2 id="news-calendar-title" className="mp-section-title">
            Official news &amp; release calendar
          </h2>
          <p className="muted small">
            Official Federal Reserve news and validated macro release dates
            with explicit BLS/BEA key-missing placeholders. External content
            is shown as data with source attribution and never invents values.
          </p>
        </div>
        <span className="badge" data-testid="news-calendar-ai-badge">
          Deterministic · no LLM
        </span>
      </div>

      <div className="nc-source-grid" data-testid="news-sources">
        {calendar.sources.length === 0 ? (
          <div
            className="card mp-section-card market-state"
            role="status"
            data-testid="news-sources-empty"
          >
            <h3 className="market-state-title">Source status unavailable</h3>
            <p>
              The API returned no official source status entries. Dependency:
              Federal Reserve RSS, Treasury, Fed H.10, BLS and BEA adapters.
            </p>
          </div>
        ) : (
          calendar.sources.map((source) => (
            <SourceCard key={source.id} source={source} />
          ))
        )}
      </div>

      <div className="nc-grid">
        <article
          className="card nc-panel"
          aria-labelledby="news-feed-title"
          data-testid="news-feed"
        >
          <div className="card-head">
            <h3 id="news-feed-title" className="card-title">
              Official news
            </h3>
            <span className="badge badge-warn">Untrusted external content</span>
          </div>
          <div className="nc-panel-body">
            {calendar.news.length === 0 ? (
              <div
                className="market-state"
                role="status"
                data-testid="news-empty"
              >
                <h4 className="market-state-title">
                  No validated official news items
                </h4>
                <p>
                  The official Federal Reserve RSS feed reported no validated
                  items or an explicit gap. No news is fabricated.
                </p>
                <p className="small muted">
                  Dependency: official Federal Reserve RSS
                  (federalreserve.gov/feeds/press_all.xml).
                </p>
              </div>
            ) : (
              <ol className="nc-news-list">
                {calendar.news.map((item, index) => (
                  <li
                    key={item.id}
                    className="nc-news-item"
                    data-testid={`news-item-${index}`}
                    data-news-id={item.id}
                    data-source={item.sourceId}
                    data-link={item.link}
                    data-published-at={item.publishedAt ?? ""}
                    data-fetched-at={item.fetchedAt}
                  >
                    <a
                      className="nc-news-link"
                      href={item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid={`news-link-${index}`}
                    >
                      {item.title}
                    </a>
                    <div className="nc-news-meta small muted">
                      <span data-testid={`news-source-label-${index}`}>
                        {item.sourceLabel} ({item.sourceId})
                      </span>
                      {" · "}
                      <span data-testid={`news-published-${index}`}>
                        {item.publishedAt === null
                          ? "Published date unavailable"
                          : `Published ${formatUtcTimestamp(item.publishedAt)}`}
                      </span>
                      {" · "}
                      <span data-testid={`news-fetched-${index}`}>
                        Fetched {formatUtcTimestamp(item.fetchedAt)}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </article>

        <article
          className="card nc-panel"
          aria-labelledby="release-calendar-title"
          data-testid="release-calendar"
        >
          <div className="card-head">
            <h3 id="release-calendar-title" className="card-title">
              Macro release calendar
            </h3>
            <span className="badge">Official sources only</span>
          </div>
          <div className="nc-panel-body">
            {calendar.releases.length === 0 ? (
              <div
                className="market-state"
                role="status"
                data-testid="release-empty"
              >
                <h4 className="market-state-title">
                  No validated release calendar entries
                </h4>
                <p>
                  The API returned no macro release entries. Dependency:
                  official US Treasury, Fed H.10, BLS and BEA sources.
                </p>
              </div>
            ) : (
              <ol className="nc-release-list">
                {calendar.releases.map((release) => (
                  <ReleaseItem key={release.id} release={release} />
                ))}
              </ol>
            )}
          </div>
        </article>
      </div>

      {calendar.gaps.length === 0 ? null : <GapList gaps={calendar.gaps} />}
    </section>
  );
}

export function NewsCalendar({
  onRefreshSession,
}: {
  readonly onRefreshSession?: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<NewsCalendarState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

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

  return (
    <NewsCalendarPanel
      state={state}
      onRetry={() => setReloadToken((token) => token + 1)}
    />
  );
}
