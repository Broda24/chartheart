import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App, LoginScreen, SetupScreen, WorkspaceShell } from "../src/App";
import type { AuthenticatedSession } from "../src/api";

const noop = (): Promise<void> => Promise.resolve();

const session: AuthenticatedSession = {
  authenticated: true,
  setupRequired: false,
  admin: { email: "operator@example.test" },
  csrfToken: "synthetic-csrf-token",
  expiresAt: "2027-01-01T10:00:00.000Z",
  idleExpiresAt: "2026-12-25T22:00:00.000Z",
};

describe("Chartheart web auth screens", () => {
  it("renders an accessible loading shell before the session check resolves", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain('role="status"');
    expect(html).toContain("Loading Chartheart");
    expect(html).toContain("Chartheart");
    expect(html).toContain("SINGLE-OPERATOR");
  });

  it("renders the first-run setup form with labels, hints and a disabled-safe submit button", () => {
    const html = renderToStaticMarkup(
      <SetupScreen
        theme="dark"
        onToggleTheme={() => undefined}
        onSubmit={() => Promise.resolve()}
        onRefreshSession={noop}
      />,
    );

    expect(html).toContain('for="setup-token"');
    expect(html).toContain("Setup token");
    expect(html).toContain('for="setup-email"');
    expect(html).toContain("Admin email");
    expect(html).toContain('for="setup-password"');
    expect(html).toContain("At least 12 characters");
    expect(html).toContain("Create Admin");
    expect(html).toContain('aria-label="Switch to light theme"');
  });

  it("renders the login form with generic credential fields and recovery guidance", () => {
    const html = renderToStaticMarkup(
      <LoginScreen
        theme="light"
        onToggleTheme={() => undefined}
        onSubmit={() => Promise.resolve()}
        onRefreshSession={noop}
        notice="Admin account created. Sign in to continue."
      />,
    );

    expect(html).toContain('for="login-email"');
    expect(html).toContain("Email");
    expect(html).toContain('for="login-password"');
    expect(html).toContain("Password");
    expect(html).toContain("Sign in");
    expect(html).toContain("Admin account created");
    expect(html).toContain("container CLI");
  });

  it("renders the authenticated shell with Market Pulse, session context, logout actions and theme toggle", () => {
    const html = renderToStaticMarkup(
      <WorkspaceShell
        session={session}
        theme="dark"
        onToggleTheme={() => undefined}
        onLogout={noop}
        onLogoutAll={noop}
        onRefreshSession={noop}
      />,
    );

    expect(html).toContain("Market Pulse");
    expect(html).toContain("Loading Coinbase BTC-USD quote");
    expect(html).toContain("operator@example.test");
    expect(html).toContain("Log out");
    expect(html).toContain("Log out all sessions");
    expect(html).toContain("2027-01-01 10:00:00 UTC");
    expect(html).toContain('aria-label="Switch to light theme"');
    expect(html).toContain("Session active");
    expect(html).toContain('href="/settings"');
    expect(html).toContain('href="/audit"');
    expect(html).toContain('data-testid="kill-switch-control"');
    expect(html).toContain('aria-label="Primary"');
  });

  it("renders the protected settings route inside the workspace shell", () => {
    const html = renderToStaticMarkup(
      <WorkspaceShell
        session={session}
        theme="light"
        onToggleTheme={() => undefined}
        onLogout={noop}
        onLogoutAll={noop}
        onRefreshSession={noop}
        path="/settings"
      />,
    );

    expect(html).toContain("Provider settings");
    expect(html).toContain("Loading provider settings");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Settings");
    expect(html).toContain('href="/settings"');
  });

  it("renders the protected Audit route inside the workspace shell", () => {
    const html = renderToStaticMarkup(
      <WorkspaceShell
        session={session}
        theme="dark"
        onToggleTheme={() => undefined}
        onLogout={noop}
        onLogoutAll={noop}
        onRefreshSession={noop}
        path="/audit"
      />,
    );
    expect(html).toContain("Audit Log");
    expect(html).toContain('href="/audit"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Loading Audit Log events");
  });
});
