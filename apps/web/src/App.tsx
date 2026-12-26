import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ApiError,
  fetchControlState,
  fetchSessionState,
  loginAdmin,
  logoutAllSessions,
  logoutSession,
  setupAdmin,
  updateKillSwitch,
  type AuthenticatedSession,
  type ControlStateResponse,
  type SessionState,
} from "./api";
import { AuditPage } from "./AuditPage";
import { SettingsPage } from "./SettingsPage";
import { MarketPulse } from "./MarketPulse";
import { ChartsPage } from "./ChartsPage";

type Theme = "dark" | "light";

const THEME_STORAGE_KEY = "chartheart-theme";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readInitialTheme(): Theme {
  if (typeof window === "undefined") {
    return "dark";
  }
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function readPathname(): string {
  return typeof window === "undefined"
    ? "/"
    : `${window.location.pathname}${window.location.search}`;
}

function pathnameOf(path: string): string {
  const withoutQuery = path.split("?")[0] ?? "/";
  return withoutQuery.length > 0 ? withoutQuery : "/";
}

function searchParam(path: string, name: string): string | null {
  const queryIndex = path.indexOf("?");
  if (queryIndex === -1) {
    return null;
  }
  return new URLSearchParams(path.slice(queryIndex + 1)).get(name);
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === "too_many_attempts" && error.retryAfterSeconds !== undefined) {
      return `Too many failed login attempts. Try again in ${error.retryAfterSeconds} second${
        error.retryAfterSeconds === 1 ? "" : "s"
      }.`;
    }
    if (error.code === "invalid_setup_token") {
      return "The setup token is invalid.";
    }
    if (error.code === "invalid_credentials") {
      return "Invalid email or password.";
    }
    return error.message;
  }
  return fallback;
}

function ThemeToggle({
  theme,
  onToggleTheme,
}: {
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
}): ReactElement {
  const label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={onToggleTheme}
      aria-label={label}
      title={label}
    >
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
      <span>{theme === "dark" ? "Light" : "Dark"}</span>
    </button>
  );
}

function BrandMark(): ReactElement {
  return (
    <div className="brand">
      <span className="brand-logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 17 9 11l4 3 7-9" />
          <path d="M4 21h16" />
        </svg>
      </span>
      <span className="brand-name">Chartheart</span>
      <span className="brand-tag">SINGLE-OPERATOR</span>
    </div>
  );
}

function AuthLayout({
  children,
  theme,
  onToggleTheme,
  wide = false,
}: {
  readonly children: ReactNode;
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
  readonly wide?: boolean;
}): ReactElement {
  return (
    <div className="auth-shell">
      <header className="auth-top">
        <BrandMark />
        <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />
      </header>
      <main className={wide ? "auth-main auth-main-wide" : "auth-main"}>
        <section className="auth-card card">{children}</section>
      </main>
    </div>
  );
}

export function LoadingScreen({
  message = "Loading Chartheart…",
  theme,
  onToggleTheme,
}: {
  readonly message?: string;
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
}): ReactElement {
  return (
    <AuthLayout theme={theme} onToggleTheme={onToggleTheme}>
      <div className="state-block" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <p>{message}</p>
      </div>
    </AuthLayout>
  );
}

function ErrorScreen({
  message,
  onRetry,
  theme,
  onToggleTheme,
}: {
  readonly message: string;
  readonly onRetry: () => void;
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
}): ReactElement {
  return (
    <AuthLayout theme={theme} onToggleTheme={onToggleTheme}>
      <div className="auth-heading">
        <span className="eyebrow">Connection problem</span>
        <h1>Chartheart could not load</h1>
      </div>
      <p className="alert alert-error" role="alert">
        {message}
      </p>
      <button type="button" className="btn btn-primary" onClick={onRetry}>
        Retry session check
      </button>
    </AuthLayout>
  );
}

export interface SetupInput {
  readonly setupToken: string;
  readonly email: string;
  readonly password: string;
}

export function SetupScreen({
  theme,
  onToggleTheme,
  onSubmit,
  onRefreshSession,
  notice,
}: {
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
  readonly onSubmit: (input: SetupInput) => Promise<void>;
  readonly onRefreshSession: () => Promise<void>;
  readonly notice?: string | null;
}): ReactElement {
  const [setupToken, setSetupToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const tokenRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setError(null);
    if (setupToken.trim().length === 0) {
      setError("Enter the setup token supplied with this deployment.");
      tokenRef.current?.focus();
      return;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError("Enter a valid Admin email address.");
      emailRef.current?.focus();
      return;
    }
    if (password.length < 12) {
      setError("Password must be at least 12 characters.");
      passwordRef.current?.focus();
      return;
    }
    if (password.length > 256) {
      setError("Password must be at most 256 characters.");
      passwordRef.current?.focus();
      return;
    }

    setPending(true);
    try {
      await onSubmit({ setupToken, email, password });
    } catch (submitError) {
      if (submitError instanceof ApiError && submitError.code === "setup_closed") {
        await onRefreshSession();
        return;
      }
      setError(describeError(submitError, "Initial setup failed. Check the Chartheart API and try again."));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout theme={theme} onToggleTheme={onToggleTheme}>
      <div className="auth-heading">
        <span className="eyebrow">First-run setup</span>
        <h1>Create the Admin account</h1>
        <p className="muted">
          This self-hosted instance accepts exactly one Admin. Setup closes permanently once the
          Admin exists; there is no public sign-up.
        </p>
      </div>
      {notice === undefined || notice === null ? null : (
        <p className="alert alert-success" role="status">
          {notice}
        </p>
      )}
      {error === null ? null : (
        <p id="setup-error" className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="field">
          <label htmlFor="setup-token">Setup token</label>
          <input
            ref={tokenRef}
            id="setup-token"
            name="setupToken"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={setupToken}
            onChange={(event) => setSetupToken(event.target.value)}
            aria-invalid={error !== null && setupToken.trim().length === 0}
            aria-describedby={error === null ? undefined : "setup-error"}
            required
          />
          <p className="hint">Supplied via CHARTHEART_SETUP_TOKEN or CHARTHEART_SETUP_TOKEN_FILE.</p>
        </div>
        <div className="field">
          <label htmlFor="setup-email">Admin email</label>
          <input
            ref={emailRef}
            id="setup-email"
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={error !== null && !EMAIL_PATTERN.test(email.trim())}
            aria-describedby={error === null ? undefined : "setup-error"}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="setup-password">Password</label>
          <input
            ref={passwordRef}
            id="setup-password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error !== null && password.length < 12}
            aria-describedby={error === null ? "setup-password-hint" : "setup-password-hint setup-error"}
            required
          />
          <p id="setup-password-hint" className="hint">
            At least 12 characters. Stored as an Argon2id hash.
          </p>
        </div>
        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? "Creating Admin…" : "Create Admin"}
        </button>
      </form>
    </AuthLayout>
  );
}

export function LoginScreen({
  theme,
  onToggleTheme,
  onSubmit,
  onRefreshSession,
  notice,
}: {
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
  readonly onSubmit: (input: { readonly email: string; readonly password: string }) => Promise<void>;
  readonly onRefreshSession: () => Promise<void>;
  readonly notice?: string | null;
}): ReactElement {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setError(null);
    if (email.trim().length === 0) {
      setError("Enter your Admin email address.");
      emailRef.current?.focus();
      return;
    }
    if (password.length === 0) {
      setError("Enter your password.");
      passwordRef.current?.focus();
      return;
    }

    setPending(true);
    try {
      await onSubmit({ email, password });
    } catch (submitError) {
      if (submitError instanceof ApiError && submitError.code === "setup_required") {
        await onRefreshSession();
        return;
      }
      setError(describeError(submitError, "Sign-in failed. Check the Chartheart API and try again."));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout theme={theme} onToggleTheme={onToggleTheme}>
      <div className="auth-heading">
        <span className="eyebrow">Single-operator instance</span>
        <h1>Sign in to Chartheart</h1>
        <p className="muted">Use the single Admin account created during first-run setup.</p>
      </div>
      {notice === undefined || notice === null ? null : (
        <p className="alert alert-success" role="status">
          {notice}
        </p>
      )}
      {error === null ? null : (
        <p id="login-error" className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="field">
          <label htmlFor="login-email">Email</label>
          <input
            ref={emailRef}
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={error !== null && email.trim().length === 0}
            aria-describedby={error === null ? undefined : "login-error"}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="login-password">Password</label>
          <input
            ref={passwordRef}
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error !== null && password.length === 0}
            aria-describedby={error === null ? undefined : "login-error"}
            required
          />
        </div>
        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="auth-footnote muted small">
        Sessions expire after 12 hours idle or 7 days total. Password recovery is available from the
        host through the container CLI.
      </p>
    </AuthLayout>
  );
}

export function WorkspaceShell({
  session,
  theme,
  onToggleTheme,
  onLogout,
  onLogoutAll,
  onRefreshSession,
  path = "/",
  onNavigate,
}: {
  readonly session: AuthenticatedSession;
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
  readonly onLogout: () => Promise<void>;
  readonly onLogoutAll: () => Promise<void>;
  readonly onRefreshSession: () => Promise<void>;
  readonly path?: string;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"logout" | "logout-all" | null>(null);
  const [control, setControl] = useState<ControlStateResponse | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const pathname = pathnameOf(path);
  const killSwitchPaused = control?.killSwitch.paused === true;

  useEffect(() => {
    let cancelled = false;
    const loadControl = async (): Promise<void> => {
      try {
        const next = await fetchControlState();
        if (!cancelled) {
          setControl(next);
          setControlError(null);
        }
      } catch (loadError) {
        if (cancelled) {
          return;
        }
        if (loadError instanceof ApiError && loadError.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        setControlError(
          describeError(
            loadError,
            "Could not load the Kill Switch control state.",
          ),
        );
      }
    };
    void loadControl();
    const timer = window.setInterval(() => {
      void loadControl();
    }, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [onRefreshSession]);

  const handleToggleKillSwitch = async (): Promise<void> => {
    if (controlPending || control === null) {
      return;
    }
    setControlPending(true);
    setControlError(null);
    try {
      const response = await updateKillSwitch(
        !control.killSwitch.paused,
        session.csrfToken,
      );
      setControl((current) =>
        current === null
          ? current
          : { ...current, killSwitch: response.killSwitch },
      );
    } catch (toggleError) {
      if (toggleError instanceof ApiError && toggleError.code === "unauthenticated") {
        await onRefreshSession();
        return;
      }
      setControlError(
        describeError(
          toggleError,
          "Could not update the Kill Switch. Check the Chartheart API and retry.",
        ),
      );
    } finally {
      setControlPending(false);
    }
  };

  const handleNav = (to: string) => (event: React.MouseEvent<HTMLAnchorElement>): void => {
    if (onNavigate === undefined) {
      return;
    }
    event.preventDefault();
    onNavigate(to);
  };

  const runAction = async (
    action: "logout" | "logout-all",
    operation: () => Promise<void>,
  ): Promise<void> => {
    if (pendingAction !== null) {
      return;
    }
    setError(null);
    setPendingAction(action);
    try {
      await operation();
    } catch (actionError) {
      if (actionError instanceof ApiError && actionError.code === "unauthenticated") {
        await onRefreshSession();
        return;
      }
      setError(describeError(actionError, "The request failed. Check that the Chartheart API is running and retry."));
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="tb-left">
          <BrandMark />
          <span className="tb-sep" aria-hidden="true" />
          <nav className="tb-nav" aria-label="Primary">
            <a
              href="/"
              className={pathname === "/" ? "tb-nav-link active" : "tb-nav-link"}
              aria-current={pathname === "/" ? "page" : undefined}
              onClick={handleNav("/")}
            >
              Market Pulse
            </a>
            <a
              href="/charts"
              className={pathname === "/charts" ? "tb-nav-link active" : "tb-nav-link"}
              aria-current={pathname === "/charts" ? "page" : undefined}
              onClick={handleNav("/charts")}
            >
              Charts
            </a>
            <a
              href="/settings"
              className={pathname === "/settings" ? "tb-nav-link active" : "tb-nav-link"}
              aria-current={pathname === "/settings" ? "page" : undefined}
              onClick={handleNav("/settings")}
            >
              Settings
            </a>
            <a
              href="/audit"
              className={pathname === "/audit" ? "tb-nav-link active" : "tb-nav-link"}
              aria-current={pathname === "/audit" ? "page" : undefined}
              onClick={handleNav("/audit")}
            >
              Audit
            </a>
          </nav>
        </div>
        <div className="tb-right">
          <div
            className="kill-switch-control"
            data-testid="kill-switch-control"
            data-paused={control === null ? "" : String(killSwitchPaused)}
          >
            <span
              className={
                killSwitchPaused
                  ? "badge badge-down"
                  : control === null
                    ? "badge"
                    : "badge badge-up"
              }
              data-testid="kill-switch-status"
            >
              {control === null
                ? "AI state…"
                : killSwitchPaused
                  ? "AI paused"
                  : "AI active"}
            </span>
            <button
              type="button"
              className={
                killSwitchPaused ? "btn btn-primary btn-sm" : "btn btn-sm"
              }
              onClick={() => void handleToggleKillSwitch()}
              disabled={controlPending || control === null}
              data-testid="kill-switch-toggle"
              title={
                killSwitchPaused
                  ? "Resume AI and execution (disable global Kill Switch)"
                  : "Pause AI and execution (enable global Kill Switch)"
              }
              aria-label={
                killSwitchPaused
                  ? "Resume AI and execution"
                  : "Pause AI and execution"
              }
            >
              {controlPending
                ? "Updating…"
                : killSwitchPaused
                  ? "Resume AI"
                  : "Pause AI"}
            </button>
          </div>
          <span className="badge badge-up">
            <span className="dot" aria-hidden="true" />
            Session active
          </span>
          <span className="operator-email" title="Signed-in Admin">
            {session.admin.email}
          </span>
          <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void runAction("logout", onLogout)}
            disabled={pendingAction !== null}
          >
            {pendingAction === "logout" ? "Logging out…" : "Log out"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void runAction("logout-all", onLogoutAll)}
            disabled={pendingAction !== null}
          >
            {pendingAction === "logout-all" ? "Logging out…" : "Log out all sessions"}
          </button>
        </div>
      </header>
      {killSwitchPaused ? (
        <div
          className="kill-switch-banner"
          role="status"
          data-testid="kill-switch-banner"
        >
          <strong>Global Kill Switch active.</strong> New AI chat, tool calls,
          Daily Brief generation and backtests are paused, and queued/running
          backtests are cancelled. Charts and Market Pulse deterministic data
          remain available. Re-enable manually to resume.
        </div>
      ) : null}
      {controlError === null ? null : (
        <p className="alert alert-error workspace-alert" role="alert">
          {controlError}
        </p>
      )}
      {pathname === "/settings" ? (
        <main className="workspace workspace-settings">
          <SettingsPage
            csrfToken={session.csrfToken}
            onRefreshSession={onRefreshSession}
          />
        </main>
      ) : pathname === "/audit" ? (
        <main className="workspace workspace-settings">
          <AuditPage
            csrfToken={session.csrfToken}
            onRefreshSession={onRefreshSession}
          />
        </main>
      ) : pathname === "/charts" ? (
        <main className="workspace workspace-charts">
          <ChartsPage
            symbol={searchParam(path, "symbol")}
            timeframe={searchParam(path, "timeframe")}
            range={searchParam(path, "range")}
            layout={searchParam(path, "layout")}
            theme={theme}
            csrfToken={session.csrfToken}
            onRefreshSession={onRefreshSession}
            killSwitchPaused={killSwitchPaused}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
        </main>
      ) : (
        <main className="workspace">
          <div className="home-stack">
            <MarketPulse
              csrfToken={session.csrfToken}
              onRefreshSession={onRefreshSession}
              killSwitchPaused={killSwitchPaused}
              {...(onNavigate === undefined ? {} : { onNavigate })}
            />
            {error === null ? null : (
              <p className="alert alert-error" role="alert">
                {error}
              </p>
            )}
            <section className="card session-card" aria-labelledby="session-title">
              <div className="card-head">
                <h2 id="session-title" className="card-title">
                  Session
                </h2>
                <span className="badge">Single-operator</span>
              </div>
              <div className="home-body">
                <dl className="kv-grid">
                  <div>
                    <dt>Admin</dt>
                    <dd>{session.admin.email}</dd>
                  </div>
                  <div>
                    <dt>Session expires</dt>
                    <dd className="mono">{formatTimestamp(session.expiresAt)}</dd>
                  </div>
                  <div>
                    <dt>Idle timeout</dt>
                    <dd className="mono">{formatTimestamp(session.idleExpiresAt)}</dd>
                  </div>
                </dl>
                <p className="muted small">
                  Signed in as the single Chartheart Operator. Use “Log out all
                  sessions” to revoke every active browser session immediately.
                </p>
              </div>
            </section>
          </div>
        </main>
      )}
    </div>
  );
}

type AppState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly session: SessionState };

export function App(): ReactElement {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [path, setPath] = useState(readPathname);
  const [state, setState] = useState<AppState>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = theme;
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // Theme persistence is optional when storage is unavailable.
      }
    }
  }, [theme]);

  const navigate = useCallback((to: string, options: { readonly replace?: boolean } = {}) => {
    if (typeof window === "undefined") {
      return;
    }
    if (options.replace === true) {
      window.history.replaceState(null, "", to);
    } else {
      window.history.pushState(null, "", to);
    }
    setPath(`${window.location.pathname}${window.location.search}`);
  }, []);

  const refreshSession = useCallback(async (): Promise<void> => {
    try {
      const session = await fetchSessionState();
      setState({ kind: "ready", session });
    } catch (error) {
      setState({
        kind: "error",
        message: describeError(
          error,
          "Cannot reach the Chartheart API. Check that the app service and Postgres are running, then retry.",
        ),
      });
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handlePopState = (): void => {
      setPath(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (state.kind !== "ready") {
      return;
    }
    const pathname = pathnameOf(path);
    if (state.session.authenticated) {
      if (pathname === "/login" || pathname === "/setup") {
        navigate("/", { replace: true });
      }
      return;
    }
    if (state.session.setupRequired) {
      if (pathname !== "/setup") {
        navigate("/setup", { replace: true });
      }
      return;
    }
    if (pathname !== "/login") {
      navigate("/login", { replace: true });
    }
  }, [navigate, path, state]);

  const handleRetry = (): void => {
    setState({ kind: "loading" });
    void refreshSession();
  };

  if (state.kind === "loading") {
    return <LoadingScreen theme={theme} onToggleTheme={toggleTheme} />;
  }
  if (state.kind === "error") {
    return (
      <ErrorScreen
        message={state.message}
        onRetry={handleRetry}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  const session = state.session;
  if (session.authenticated) {
    const pathname = pathnameOf(path);
    if (pathname === "/login" || pathname === "/setup") {
      return <LoadingScreen message="Redirecting to workspace…" theme={theme} onToggleTheme={toggleTheme} />;
    }
    const handleLogout = async (): Promise<void> => {
      try {
        await logoutSession(session.csrfToken);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "unauthenticated")) {
          throw error;
        }
      }
      setNotice(null);
      setState({ kind: "ready", session: { authenticated: false, setupRequired: false } });
      navigate("/login", { replace: true });
    };
    const handleLogoutAll = async (): Promise<void> => {
      try {
        await logoutAllSessions(session.csrfToken);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "unauthenticated")) {
          throw error;
        }
      }
      setNotice("All sessions have been logged out.");
      setState({ kind: "ready", session: { authenticated: false, setupRequired: false } });
      navigate("/login", { replace: true });
    };
    return (
      <WorkspaceShell
        session={session}
        theme={theme}
        onToggleTheme={toggleTheme}
        onLogout={handleLogout}
        onLogoutAll={handleLogoutAll}
        onRefreshSession={refreshSession}
        path={path}
        onNavigate={(to) => navigate(to)}
      />
    );
  }

  if (session.setupRequired) {
    if (pathnameOf(path) !== "/setup") {
      return <LoadingScreen message="Redirecting to setup…" theme={theme} onToggleTheme={toggleTheme} />;
    }
    const handleSetup = async (input: SetupInput): Promise<void> => {
      await setupAdmin(input);
      const nextSession = await fetchSessionState();
      setNotice("Admin account created. Sign in to continue.");
      setState({ kind: "ready", session: nextSession });
      navigate("/login", { replace: true });
    };
    return (
      <SetupScreen
        theme={theme}
        onToggleTheme={toggleTheme}
        onSubmit={handleSetup}
        onRefreshSession={refreshSession}
        notice={notice}
      />
    );
  }

  if (pathnameOf(path) !== "/login") {
    return <LoadingScreen message="Redirecting to sign in…" theme={theme} onToggleTheme={toggleTheme} />;
  }
  const handleLogin = async (input: {
    readonly email: string;
    readonly password: string;
  }): Promise<void> => {
    const nextSession = await loginAdmin(input);
    setNotice(null);
    setState({ kind: "ready", session: nextSession });
    navigate("/", { replace: true });
  };
  return (
    <LoginScreen
      theme={theme}
      onToggleTheme={toggleTheme}
      onSubmit={handleLogin}
      onRefreshSession={refreshSession}
      notice={notice}
    />
  );
}
