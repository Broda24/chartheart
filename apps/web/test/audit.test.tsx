import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AuditPage,
  AuditPanel,
  EMPTY_AUDIT_FILTERS,
  type AuditPanelProps,
  type AuditPanelState,
} from "../src/AuditPage";
import type { AuditEvent } from "../src/api";

const noop = (): void => undefined;

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    actor: "admin:operator@example.test",
    action: "auth.login.succeeded",
    provider: null,
    outcome: "success",
    occurredAt: "2026-12-26T10:00:00.000Z",
    metadata: { status: "completed" },
    ...overrides,
  };
}

function renderPanel(
  state: AuditPanelState,
  overrides: Partial<AuditPanelProps> = {},
): string {
  return renderToStaticMarkup(
    <AuditPanel
      draft={EMPTY_AUDIT_FILTERS}
      state={state}
      exporting={false}
      exportNotice={null}
      exportError={null}
      onDraftChange={noop}
      onApply={noop}
      onReset={noop}
      onExport={noop}
      onRetry={noop}
      onPage={noop}
      onLimitChange={noop}
      {...overrides}
    />,
  );
}

describe("Audit Log page", () => {
  it("renders the Audit header, filter controls, export action and loading state", () => {
    const html = renderPanel({ kind: "loading" });
    expect(html).toContain("Audit Log");
    expect(html).toContain("append-only audit trail");
    expect(html).toContain('for="audit-filter-category"');
    expect(html).toContain('for="audit-filter-action"');
    expect(html).toContain('for="audit-filter-provider"');
    expect(html).toContain('for="audit-filter-outcome"');
    expect(html).toContain('for="audit-filter-from"');
    expect(html).toContain('for="audit-filter-to"');
    expect(html).toContain("Auth");
    expect(html).toContain("Kill Switch");
    expect(html).toContain("Retention");
    expect(html).toContain("auth.login.succeeded");
    expect(html).toContain("kill_switch.enabled");
    expect(html).toContain("coinbase");
    expect(html).toContain('data-testid="audit-export"');
    expect(html).toContain("Loading Audit Log events");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Delete");
    expect(html).not.toContain("Edit event");

    const page = renderToStaticMarkup(
      <AuditPage
        csrfToken="synthetic-csrf-token"
        onRefreshSession={() => Promise.resolve()}
      />,
    );
    expect(page).toContain("Audit Log");
    expect(page).toContain("Loading Audit Log events");
  });

  it("renders events with escaped metadata, no raw HTML and pagination controls", () => {
    const html = renderPanel({
      kind: "ready",
      events: [
        event(),
        event({
          id: "22222222-2222-4222-8222-222222222222",
          actor: "cli",
          action: "kill_switch.enabled",
          outcome: "enabled",
          provider: null,
          metadata: {
            state: "enabled",
            reason: "manual",
            argsSummary: "<script>alert('x')</script>",
          },
        }),
        event({
          id: "33333333-3333-4333-8333-333333333333",
          actor: "cli",
          action: "provider.disabled",
          provider: "coinbase",
          outcome: "disabled",
          metadata: { state: "disabled", reason: "manual" },
        }),
      ],
      total: 120,
      limit: 50,
      offset: 50,
    });
    expect(html).toContain('data-testid="audit-table"');
    expect(html).toContain("Showing 51–100 of 120 events");
    expect(html).toContain("auth.login.succeeded");
    expect(html).toContain("kill_switch.enabled");
    expect(html).toContain("provider.disabled");
    expect(html).toContain("coinbase");
    expect(html).toContain("&lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert('x')</script>");
    expect(html).toContain("Previous");
    expect(html).toContain("Next");
    expect(html).toContain("Occurred (UTC)");
    expect(html).toContain("Metadata");
  });

  it("renders empty, error, export notice/error states and accessible alerts", () => {
    const empty = renderPanel({
      kind: "ready",
      events: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
    expect(empty).toContain('data-testid="audit-empty"');
    expect(empty).toContain("No audit events match these filters");

    const error = renderPanel({ kind: "error", message: "Audit query failed." });
    expect(error).toContain('role="alert"');
    expect(error).toContain("Audit query failed.");
    expect(error).toContain("Retry Audit Log");

    const exporting = renderPanel(
      { kind: "ready", events: [event()], total: 1, limit: 50, offset: 0 },
      {
        exporting: true,
        exportNotice: "Exported 1 event to chartheart-audit.json.",
        exportError: null,
      },
    );
    expect(exporting).toContain("Exporting…");
    expect(exporting).toContain("Exported 1 event to chartheart-audit.json.");
    expect(exporting).toContain("Showing 1–1 of 1 event");
  });
});
