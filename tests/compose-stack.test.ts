import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

interface ComposeService {
  readonly image?: string;
  readonly build?: {
    readonly context?: string;
    readonly dockerfile?: string;
  };
  readonly command?: readonly string[];
  readonly ports?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  readonly volumes?: readonly string[];
  readonly networks?: readonly string[];
  readonly network_mode?: string;
  readonly read_only?: boolean;
  readonly tmpfs?: readonly string[];
  readonly cap_drop?: readonly string[];
  readonly security_opt?: readonly string[];
  readonly pids_limit?: number;
  readonly user?: string;
  readonly healthcheck?: {
    readonly test?: readonly string[];
    readonly interval?: string;
    readonly timeout?: string;
    readonly retries?: number;
  };
  readonly mem_limit?: string;
  readonly memswap_limit?: string;
  readonly cpus?: number;
  readonly profiles?: readonly string[];
  readonly stop_grace_period?: string;
  readonly depends_on?: Readonly<Record<string, unknown>>;
  readonly restart?: string;
  readonly secrets?: readonly (string | { readonly source?: string; readonly target?: string })[];
}

interface ComposeDocument {
  readonly services: Readonly<Record<string, ComposeService>>;
  readonly volumes?: Readonly<Record<string, unknown>>;
  readonly networks?: Readonly<Record<string, unknown>>;
  readonly secrets?: Readonly<Record<string, { readonly file?: string }>>;
}

interface CiJob {
  readonly steps?: ReadonlyArray<{ readonly run?: string; readonly uses?: string; readonly env?: Readonly<Record<string, string>> }>;
  readonly env?: Readonly<Record<string, string>>;
  readonly services?: Readonly<Record<string, { readonly image?: string; readonly env?: Readonly<Record<string, string>> }>>;
}

interface CiWorkflow {
  readonly permissions?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<Record<string, CiJob>>;
}

const composeText = readFileSync(join(repoRoot, "compose.yaml"), "utf8");
const compose = parse(composeText) as ComposeDocument;
const dockerfileText = readFileSync(join(repoRoot, "deploy", "Dockerfile"), "utf8");
const dockerignoreText = readFileSync(join(repoRoot, ".dockerignore"), "utf8");
const ciText = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
const ci = parse(ciText) as CiWorkflow;

function memoryMegabytes(limit: string | undefined): number {
  if (limit === undefined) {
    return 0;
  }
  const match = /^(\d+)([mg])$/i.exec(limit.trim());
  if (match === null) {
    throw new Error(`Unsupported memory limit: ${limit}`);
  }
  const value = Number(match[1]);
  return (match[2] ?? "").toLowerCase() === "g" ? value * 1024 : value;
}

describe("Compose core stack topology", () => {
  it("defines the core services plus the optional profiled AGPL pinets preview and sandbox add-ons", () => {
    expect(Object.keys(compose.services).sort()).toEqual([
      "app",
      "pinets-preview",
      "pinets-worker",
      "postgres",
      "worker",
    ]);
    expect(compose.services.postgres?.image).toMatch(/^postgres:\d+-alpine$/);
    expect(compose.services.app?.command).toEqual(["node", "apps/server/dist/main.js"]);
    expect(compose.services.worker?.command).toEqual(["node", "apps/worker/dist/main.js"]);
    expect(compose.services.app?.image).toBe(compose.services.worker?.image);
    expect(compose.services.app?.build).toMatchObject({
      context: ".",
      dockerfile: "deploy/Dockerfile",
    });
    expect(compose.services.worker?.build).toMatchObject({
      context: ".",
      dockerfile: "deploy/Dockerfile",
    });
    expect(compose.services.worker?.depends_on?.postgres).toEqual({
      condition: "service_healthy",
    });
    expect(compose.services.app?.depends_on?.postgres).toEqual({
      condition: "service_healthy",
    });
    for (const serviceName of ["pinets-preview", "pinets-worker"] as const) {
      expect(compose.services[serviceName]?.image).toBe("chartheart-pinets:local");
      expect(compose.services[serviceName]?.profiles).toEqual(["pinets"]);
      expect(compose.services[serviceName]?.build).toMatchObject({
        context: "./addons/pinets",
        dockerfile: "Dockerfile",
      });
    }
    expect(compose.services.app?.profiles).toBeUndefined();
    expect(compose.services.worker?.profiles).toBeUndefined();
    expect(compose.services.postgres?.profiles).toBeUndefined();
  });

  it("exposes only the app port, keeps core/preview internal on one network and disables all sandbox networking", () => {
    expect(compose.services.app?.ports).toEqual(["${CHARTHEART_PORT:-3000}:3000"]);
    expect(compose.services.postgres?.ports).toBeUndefined();
    expect(compose.services.worker?.ports).toBeUndefined();
    expect(compose.services["pinets-preview"]?.ports).toBeUndefined();
    expect(compose.services["pinets-worker"]?.ports).toBeUndefined();
    expect(compose.networks?.core).toBeDefined();

    for (const serviceName of ["app", "postgres", "worker", "pinets-preview"] as const) {
      expect(compose.services[serviceName]?.networks).toEqual(["core"]);
    }
    expect(compose.services["pinets-worker"]?.network_mode).toBe("none");
    expect(compose.services["pinets-worker"]?.networks).toBeUndefined();
  });

  it("defines healthchecks for all core and optional add-on containers", () => {
    const postgresHealth = compose.services.postgres?.healthcheck?.test?.join(" ") ?? "";
    const appHealth = compose.services.app?.healthcheck?.test?.join(" ") ?? "";
    const workerHealth = compose.services.worker?.healthcheck?.test?.join(" ") ?? "";
    const pinetsPreviewHealth =
      compose.services["pinets-preview"]?.healthcheck?.test?.join(" ") ?? "";
    const pinetsSandboxHealth =
      compose.services["pinets-worker"]?.healthcheck?.test?.join(" ") ?? "";

    expect(postgresHealth).toContain("pg_isready");
    expect(appHealth).toContain("http://127.0.0.1:3000/health");
    expect(workerHealth).toContain("worker-health");
    expect(pinetsPreviewHealth).toContain("http://127.0.0.1:8090/health");
    expect(pinetsSandboxHealth).toContain("/spool/inbox");
    for (const service of Object.values(compose.services)) {
      expect(service.healthcheck?.interval).toBeDefined();
      expect(service.healthcheck?.timeout).toBeDefined();
      expect(service.healthcheck?.retries).toBeGreaterThan(0);
    }
  });

  it("enforces the 2 vCPU / 4 GB home-server memory caps including the optional add-on", () => {
    expect(compose.services.postgres?.mem_limit).toBe("768m");
    expect(compose.services.app?.mem_limit).toBe("768m");
    expect(compose.services.worker?.mem_limit).toBe("512m");
    expect(compose.services.postgres?.memswap_limit).toBe("768m");
    expect(compose.services.app?.memswap_limit).toBe("768m");
    expect(compose.services.worker?.memswap_limit).toBe("512m");
    expect(compose.services["pinets-worker"]?.mem_limit).toBe("768m");
    expect(compose.services["pinets-worker"]?.memswap_limit).toBe("768m");
    expect(compose.services["pinets-worker"]?.cpus).toBe(1);
    expect(compose.services["pinets-preview"]?.mem_limit).toBe("256m");
    expect(compose.services["pinets-preview"]?.memswap_limit).toBe("256m");
    expect(compose.services["pinets-preview"]?.cpus).toBe(0.5);

    const totalMb =
      memoryMegabytes(compose.services.postgres?.mem_limit) +
      memoryMegabytes(compose.services.app?.mem_limit) +
      memoryMegabytes(compose.services.worker?.mem_limit);
    expect(totalMb).toBe(2048);
    expect(totalMb).toBeLessThanOrEqual(4096);
    const totalWithPinetsMb =
      totalMb +
      memoryMegabytes(compose.services["pinets-worker"]?.mem_limit) +
      memoryMegabytes(compose.services["pinets-preview"]?.mem_limit);
    expect(totalWithPinetsMb).toBe(3072);
    expect(totalWithPinetsMb).toBeLessThanOrEqual(4096);
  });

  it("persists Postgres data and the backtest spool in named volumes and supports clean shutdown", () => {
    expect(compose.services.postgres?.volumes).toContain(
      "postgres_data:/var/lib/postgresql/data",
    );
    expect(compose.services.worker?.volumes).toContain(
      "backtest_spool:/var/lib/chartheart/backtest-spool",
    );
    expect(compose.services.worker?.environment?.WORKER_BACKTEST_SPOOL_DIR).toBe(
      "/var/lib/chartheart/backtest-spool",
    );
    expect(compose.services["pinets-worker"]?.volumes).toEqual([
      "backtest_spool:/spool",
    ]);
    for (const serviceName of ["worker", "pinets-worker"] as const) {
      for (const volume of compose.services[serviceName]?.volumes ?? []) {
        expect(volume.startsWith("./")).toBe(false);
        expect(volume.startsWith("/")).toBe(false);
        expect(volume).not.toContain("docker.sock");
      }
    }
    expect(compose.volumes?.postgres_data).toBeDefined();
    expect(compose.volumes?.backtest_spool).toBeDefined();
    for (const service of Object.values(compose.services)) {
      expect(service.stop_grace_period).toBeDefined();
    }
  });

  it("hardens the pinets-worker sandbox with read-only rootfs, tmpfs, caps, seccomp, limits and no secrets", () => {
    const sandbox = compose.services["pinets-worker"];
    expect(sandbox?.command).toEqual(["node", "sandbox.mjs"]);
    expect(sandbox?.user).toBe("1000:1000");
    expect(sandbox?.network_mode).toBe("none");
    expect(sandbox?.read_only).toBe(true);
    expect(sandbox?.tmpfs).toBeDefined();
    expect(sandbox?.tmpfs?.some((entry) => entry.startsWith("/tmp:rw"))).toBe(true);
    expect(sandbox?.cap_drop).toEqual(["ALL"]);
    expect(sandbox?.security_opt).toContain("no-new-privileges:true");
    expect(
      sandbox?.security_opt?.some((entry) =>
        entry.startsWith("seccomp=./deploy/pinets-seccomp.json"),
      ),
    ).toBe(true);
    expect(sandbox?.pids_limit).toBeGreaterThan(0);
    expect(sandbox?.pids_limit).toBeLessThanOrEqual(64);
    expect(sandbox?.secrets).toBeUndefined();
    expect(sandbox?.ports).toBeUndefined();
    expect(sandbox?.volumes).toEqual(["backtest_spool:/spool"]);
    const sandboxEnv = sandbox?.environment ?? {};
    expect(Object.keys(sandboxEnv).sort()).toEqual(["NODE_ENV", "SPOOL_DIR"]);
    expect(JSON.stringify(sandboxEnv)).not.toMatch(
      /DATABASE_URL|VAULT|SECRET|TOKEN|API_KEY|PASSWORD|CREDENTIAL/,
    );
    expect(compose.services.worker?.secrets).toBeUndefined();
    const seccompPath = join(repoRoot, "deploy", "pinets-seccomp.json");
    expect(existsSync(seccompPath)).toBe(true);
    const seccomp = JSON.parse(readFileSync(seccompPath, "utf8")) as {
      readonly defaultAction?: string;
      readonly syscalls?: readonly unknown[];
    };
    expect(seccomp.defaultAction).toBe("SCMP_ACT_ERRNO");
    expect(Array.isArray(seccomp.syscalls)).toBe(true);
    const preview = compose.services["pinets-preview"];
    expect(preview?.command).toEqual(["node", "server.mjs"]);
    expect(preview?.environment?.PORT).toBe("8090");
    expect(preview?.secrets).toBeUndefined();
    expect(preview?.ports).toBeUndefined();
    expect(JSON.stringify(preview?.environment ?? {})).not.toMatch(
      /DATABASE_URL|VAULT|SECRET|TOKEN|API_KEY|PASSWORD|CREDENTIAL/,
    );
  });

  it("mounts the vault keyring as a Docker secret only into the app container", () => {
    const appEnv = compose.services.app?.environment ?? {};
    expect(appEnv.CHARTHEART_VAULT_KEY_FILE).toBe("/run/secrets/chartheart_vault_keyring");
    expect(compose.services.app?.secrets).toContain("chartheart_vault_keyring");
    expect(compose.services.worker?.secrets).toBeUndefined();
    expect(compose.services.postgres?.secrets).toBeUndefined();
    expect(compose.services["pinets-preview"]?.secrets).toBeUndefined();
    expect(compose.services["pinets-worker"]?.secrets).toBeUndefined();
    const workerEnv = compose.services.worker?.environment ?? {};
    expect(workerEnv.CHARTHEART_VAULT_KEY_FILE).toBeUndefined();
    expect(workerEnv.CHARTHEART_VAULT_KEYRING_FILE).toBeUndefined();
    expect(appEnv.CHARTHEART_VAULT_KEYRING_FILE).toBeUndefined();
    const pinetsEnv = compose.services["pinets-worker"]?.environment ?? {};
    expect(JSON.stringify(pinetsEnv)).not.toMatch(/DATABASE_URL|VAULT|SECRET|TOKEN|API_KEY/);
    expect(compose.secrets?.chartheart_vault_keyring?.file).toBe(
      "${CHARTHEART_VAULT_KEYRING_FILE:-./secrets/vault_keyring.json}",
    );
    for (const service of Object.values(compose.services)) {
      for (const keyName of Object.keys(service.environment ?? {})) {
        expect(keyName).not.toMatch(/VAULT_KEY$|VAULT_KEEP|MASTER_KEY|PRIVATE_KEY/);
      }
    }
  });

  it("uses environment interpolation for database and auth settings with placeholders only", () => {
    const postgresEnv = compose.services.postgres?.environment ?? {};
    expect(postgresEnv.POSTGRES_PASSWORD).toMatch(/^\$\{POSTGRES_PASSWORD:-[^}]+\}$/);
    for (const serviceName of ["app", "worker"] as const) {
      const databaseUrl = compose.services[serviceName]?.environment?.DATABASE_URL ?? "";
      expect(databaseUrl).toContain("${POSTGRES_PASSWORD");
      expect(databaseUrl).toContain("@postgres:5432/");
    }

    const appEnv = compose.services.app?.environment ?? {};
    expect(appEnv.CHARTHEART_SETUP_TOKEN).toBe("${CHARTHEART_SETUP_TOKEN:-}");
    expect(appEnv.CHARTHEART_SETUP_TOKEN_FILE).toBe("${CHARTHEART_SETUP_TOKEN_FILE:-}");
    expect(appEnv.CHARTHEART_PUBLIC_ORIGIN).toBe("${CHARTHEART_PUBLIC_ORIGIN:-}");
    expect(appEnv.CHARTHEART_TRUST_PROXY).toBe("${CHARTHEART_TRUST_PROXY:-false}");
    expect(appEnv.CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS).toBe(
      "${CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS:-43200}",
    );
    expect(appEnv.CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS).toBe(
      "${CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS:-604800}",
    );
    expect(appEnv.CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS).toBe(
      "${CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS:-2}",
    );
    expect(appEnv.CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS).toBe(
      "${CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS:-300}",
    );
    expect(appEnv.CHARTHEART_SETUP_RATE_LIMIT_MAX).toBe(
      "${CHARTHEART_SETUP_RATE_LIMIT_MAX:-5}",
    );
    expect(appEnv.CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS).toBe(
      "${CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS:-600}",
    );
    expect(appEnv.CHARTHEART_LOGIN_RATE_LIMIT_MAX).toBe(
      "${CHARTHEART_LOGIN_RATE_LIMIT_MAX:-30}",
    );
    expect(appEnv.CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS).toBe(
      "${CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS:-300}",
    );
    expect(appEnv.CHARTHEART_COINBASE_BASE_URL).toBe(
      "${CHARTHEART_COINBASE_BASE_URL:-https://api.coinbase.com}",
    );
    expect(appEnv.CHARTHEART_COINBASE_TIMEOUT_MS).toBe(
      "${CHARTHEART_COINBASE_TIMEOUT_MS:-5000}",
    );
    expect(appEnv.CHARTHEART_COINBASE_POLL_INTERVAL_MS).toBe(
      "${CHARTHEART_COINBASE_POLL_INTERVAL_MS:-5000}",
    );
    expect(appEnv.CHARTHEART_COINBASE_STALE_AFTER_MS).toBe(
      "${CHARTHEART_COINBASE_STALE_AFTER_MS:-30000}",
    );
    expect(appEnv.CHARTHEART_ALPACA_BASE_URL).toBe(
      "${CHARTHEART_ALPACA_BASE_URL:-https://data.alpaca.markets}",
    );
    expect(appEnv.CHARTHEART_ALPACA_FEED).toBe(
      "${CHARTHEART_ALPACA_FEED:-iex}",
    );
    expect(appEnv.CHARTHEART_TREASURY_YIELD_BASE_URL).toBe(
      "${CHARTHEART_TREASURY_YIELD_BASE_URL:-https://home.treasury.gov}",
    );
    expect(appEnv.CHARTHEART_FED_H10_BASE_URL).toBe(
      "${CHARTHEART_FED_H10_BASE_URL:-https://www.federalreserve.gov}",
    );
    expect(appEnv.CHARTHEART_MARKETDATA_FED_H10_BASE_URL).toBe(
      "${CHARTHEART_MARKETDATA_FED_H10_BASE_URL:-}",
    );
    expect(appEnv.CHARTHEART_PINETS_ADDON_URL).toBe(
      "${CHARTHEART_PINETS_ADDON_URL:-}",
    );
    expect(composeText).not.toContain("coinbase-fixture");
    expect(composeText).not.toContain("ai-fixture");
    expect(composeText).not.toContain("compose.e2e.yaml");
    for (const service of Object.values(compose.services)) {
      for (const secretName of Object.keys(service.environment ?? {})) {
        expect(secretName).not.toMatch(/COINBASE.*KEY|API_KEY/);
      }
    }
  });

  it("keeps the Coinbase and macro fixtures isolated to the test/E2E Compose override", () => {
    const e2eCompose = parse(
      readFileSync(join(repoRoot, "compose.e2e.yaml"), "utf8"),
    ) as ComposeDocument;
    expect(Object.keys(e2eCompose.services).sort()).toEqual([
      "ai-fixture",
      "app",
      "coinbase-fixture",
      "macro-fixture",
    ]);
    expect(e2eCompose.services["ai-fixture"]?.image).toBe("node:26-alpine");
    expect(e2eCompose.services["ai-fixture"]?.ports).toEqual([
      "127.0.0.1:${CHARTHEART_AI_FIXTURE_PORT:-18083}:8080",
    ]);
    expect(e2eCompose.services["ai-fixture"]?.networks).toEqual(["core"]);
    expect(e2eCompose.services["coinbase-fixture"]?.image).toBe("node:26-alpine");
    expect(e2eCompose.services["coinbase-fixture"]?.ports).toEqual([
      "127.0.0.1:${CHARTHEART_FIXTURE_PORT:-18080}:8080",
    ]);
    expect(e2eCompose.services["coinbase-fixture"]?.networks).toEqual(["core"]);
    expect(e2eCompose.services["macro-fixture"]?.image).toBe("node:26-alpine");
    expect(e2eCompose.services["macro-fixture"]?.ports).toEqual([
      "127.0.0.1:${CHARTHEART_MACRO_FIXTURE_PORT:-18081}:8080",
    ]);
    expect(e2eCompose.services["macro-fixture"]?.networks).toEqual(["core"]);
    const appEnv = e2eCompose.services.app?.environment ?? {};
    expect(appEnv.CHARTHEART_COINBASE_BASE_URL).toBe(
      "http://coinbase-fixture:8080",
    );
    expect(appEnv.CHARTHEART_ALPACA_BASE_URL).toBe(
      "http://coinbase-fixture:8080/alpaca",
    );
    expect(appEnv.CHARTHEART_ALPACA_FEED).toBe("iex");
    expect(appEnv.CHARTHEART_TREASURY_YIELD_BASE_URL).toBe(
      "http://coinbase-fixture:8080/treasury",
    );
    expect(appEnv.CHARTHEART_FED_H10_BASE_URL).toBe(
      "http://macro-fixture:8080",
    );
    expect(appEnv.CHARTHEART_MARKETDATA_FED_H10_BASE_URL).toBe(
      "http://coinbase-fixture:8080/fed",
    );
    expect(appEnv.CHARTHEART_COINBASE_STALE_AFTER_MS).toBe("3000");
    expect(appEnv.CHARTHEART_PINETS_ADDON_URL).toBe(
      "${CHARTHEART_PINETS_ADDON_URL:-}",
    );
    for (const envName of [
      "CHARTHEART_TREASURY_BASE_URL",
      "CHARTHEART_FED_H10_BASE_URL",
      "CHARTHEART_BLS_BASE_URL",
      "CHARTHEART_BEA_BASE_URL",
      "CHARTHEART_RSS_BASE_URL",
      "CHARTHEART_FEAR_GREED_BASE_URL",
      "CHARTHEART_DERIBIT_BASE_URL",
    ]) {
      expect(appEnv[envName]).toBe("http://macro-fixture:8080");
    }
    expect(e2eCompose.services.app?.depends_on?.["coinbase-fixture"]).toEqual({
      condition: "service_healthy",
    });
    expect(e2eCompose.services.app?.depends_on?.["macro-fixture"]).toEqual({
      condition: "service_healthy",
    });
    expect(e2eCompose.services.app?.depends_on?.["ai-fixture"]).toEqual({
      condition: "service_healthy",
    });
    expect(existsSync(join(repoRoot, "scripts", "coinbase-fixture-server.mjs"))).toBe(true);
    expect(existsSync(join(repoRoot, "scripts", "macro-fixture-server.mjs"))).toBe(true);
    expect(existsSync(join(repoRoot, "scripts", "ai-fixture-server.mjs"))).toBe(true);
    const aiFixtureScript = readFileSync(
      join(repoRoot, "scripts", "ai-fixture-server.mjs"),
      "utf8",
    );
    for (const scenario of [
      "annotations-explain",
      "annotations-mark",
      "annotations-invalid",
    ]) {
      expect(aiFixtureScript).toContain(scenario);
      expect(composeText).not.toContain(scenario);
    }
    const chartsQuantSpec = readFileSync(
      join(repoRoot, "e2e", "charts-quant.spec.ts"),
      "utf8",
    );
    for (const expected of [
      "annotations-explain",
      "annotations-mark",
      "annotations-invalid",
      "chart-annotations-explain.png",
      "chart-annotations-mark.png",
      "expectAnnotationsMatchBars",
    ]) {
      expect(chartsQuantSpec).toContain(expected);
    }
  });
});

describe("container build and CI smoke guards", () => {
  it("ships Vela attribution notices and license files in the Docker image", () => {
    expect(dockerfileText).toContain("COPY THIRD-PARTY-NOTICES.md ./");
    expect(dockerfileText).toContain("COPY licenses ./licenses");
    expect(
      existsSync(join(repoRoot, "apps", "web", "public", "third-party-notices.txt")),
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, "apps", "web", "public", "vela-LICENSE.txt")),
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, "apps", "web", "public", "vela-NOTICE.txt")),
    ).toBe(true);
  });

  it("builds one shared core image with a non-root runtime user and no PineTS add-on", () => {
    expect(dockerfileText).toContain("pnpm install --frozen-lockfile");
    expect(dockerfileText).toContain("pnpm build");
    expect(dockerfileText).toContain("pnpm prune --prod");
    expect(dockerfileText).toMatch(/^USER node$/m);
    expect(dockerfileText).toContain('CMD ["node", "apps/server/dist/main.js"]');
    expect(dockerfileText).not.toContain("COPY .env");
    expect(dockerfileText).not.toMatch(/\broot\b/);
    expect(dockerfileText).not.toContain("addons");
    expect(dockerfileText).not.toContain("pinets-worker");
    expect(dockerfileText).not.toMatch(/\bpinets\b/);
    expect(dockerfileText).not.toContain("@luxalgo/vela-pinets");
  });

  it("excludes local environment, git, dependency state and the add-on from the core Docker build context", () => {
    for (const entry of [
      ".git",
      "node_modules",
      "**/node_modules",
      ".env",
      ".env.*",
      "secrets",
      "addons",
    ]) {
      expect(dockerignoreText.split(/\r?\n/)).toContain(entry);
    }
  });

  it("keeps the five required CI job names and adds a real Docker Compose smoke job", () => {
    expect(ci.permissions).toEqual({ contents: "read" });
    for (const required of ["typecheck", "lint", "test", "build", "secret-scan"]) {
      expect(ci.jobs[required]).toBeDefined();
    }
    const smoke = ci.jobs["compose-smoke"];
    expect(smoke).toBeDefined();
    const runs = (smoke?.steps ?? [])
      .map((step) => step.run)
      .filter((run): run is string => typeof run === "string");
    expect(runs.some((run) => run.includes("docker compose -f compose.yaml config"))).toBe(true);
    expect(runs.some((run) => run.includes("--profile pinets config --quiet"))).toBe(true);
    expect(runs.some((run) => run.includes("docker compose -f compose.yaml build"))).toBe(true);
    expect(runs.some((run) => run.includes("check-sbom-boundary.mjs"))).toBe(true);
    const keyringRuns = runs.filter(
      (run) => run.includes("vault_keyring.json") && run.includes("openssl rand -base64 32"),
    );
    expect(keyringRuns.length).toBeGreaterThan(0);
    expect(runs.some((run) => run.includes("node scripts/compose-smoke.mjs"))).toBe(true);
    expect(runs.some((run) => run.includes("down --volumes"))).toBe(true);

    expect(existsSync(join(repoRoot, "scripts", "compose-smoke.mjs"))).toBe(true);
    const smokeScript = readFileSync(join(repoRoot, "scripts", "compose-smoke.mjs"), "utf8");
    expect(smokeScript).toContain("HostConfig.Memory");
    expect(smokeScript).toContain("worker-health");
    expect(smokeScript).toContain("schema_migrations");
    expect(smokeScript).toContain("secret-like value leaked");
    expect(smokeScript).toContain("rotate-secrets");
    expect(smokeScript).toContain("vault_keyring.json");
    expect(smokeScript).toContain("providerFixtureBaseUrl");
    expect(smokeScript).toContain("audit_events");
    expect(smokeScript).toContain("vault.locked_denied");
    expect(smokeScript).toContain("Secret Vault is locked");
    expect(smokeScript).toContain("CHARTHEART_VAULT_KEY_FILE");
    expect(smokeScript).toContain("provider.connection.tested");
    expect(smokeScript).toContain("settingsBaseHeaders");
    expect(smokeScript).toMatch(/method: "DELETE",\s+headers: settingsBaseHeaders/);
    expect(smokeScript).toContain("compose.e2e.yaml");
    expect(smokeScript).toContain("waitForQuoteSnapshot");
    expect(smokeScript).toContain("quotePayloadMarker");
    expect(smokeScript).toContain("/api/market/quote/BTC-USD");
    expect(smokeScript).toContain("/api/market/chart/bars");
    expect(smokeScript).toContain("alpacaApiKey");
    expect(smokeScript).toContain("Alpaca chart history did not match");
    expect(smokeScript).toContain("alpacaMode");
    expect(smokeScript).toContain("/api/macro/regime");
    expect(smokeScript).toContain("macro regime snapshot did not match");
    expect(ciText).not.toContain("pull_request_target");
    expect(ciText).not.toContain("self-hosted");
  });

  it("runs real Postgres integration tests and browser Playwright E2E in CI", () => {
    const testJob = ci.jobs.test;
    expect(testJob?.services?.postgres?.image).toBe("postgres:17-alpine");
    expect(testJob?.env?.CHARTHEART_TEST_DATABASE_URL).toContain("@127.0.0.1:5432/");
    const testRuns = (testJob?.steps ?? [])
      .map((step) => step.run)
      .filter((run): run is string => typeof run === "string");
    expect(testRuns).toContain("pnpm test");

    const e2e = ci.jobs.e2e;
    expect(e2e).toBeDefined();
    const e2eRuns = (e2e?.steps ?? [])
      .map((step) => step.run)
      .filter((run): run is string => typeof run === "string");
    expect(e2eRuns.some((run) => run.includes("playwright install --with-deps chromium"))).toBe(
      true,
    );
    expect(
      e2eRuns.some(
        (run) =>
          run.includes("vault_keyring.json") &&
          run.includes("openssl rand -base64 32"),
      ),
    ).toBe(true);
    expect(
      e2eRuns.some(
        (run) =>
          run.includes("docker compose -f compose.yaml -f compose.e2e.yaml -p chartheart-e2e") &&
          run.includes("--profile pinets up"),
      ),
    ).toBe(true);
    expect(e2eRuns).toContain("pnpm test:e2e");
    expect(e2e?.env?.CHARTHEART_PINETS_ADDON_URL).toBe(
      "http://pinets-preview:8090",
    );
    expect(e2eRuns.some((run) => run.includes("down --volumes --remove-orphans"))).toBe(true);
    expect(e2e?.env?.CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS).toBe("8");
    expect(String(e2e?.env?.CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS)).toBe("30");
    expect(String(e2e?.env?.CHARTHEART_SETUP_RATE_LIMIT_MAX)).toBe("100");
    expect(String(e2e?.env?.CHARTHEART_LOGIN_RATE_LIMIT_MAX)).toBe("1000");
    expect(e2e?.env?.E2E_VAULT_KEYRING_PATH).toBe("secrets/vault_keyring.json");
    expect(e2e?.env?.E2E_COMPOSE_PROJECT).toBe("chartheart-e2e");
    expect(e2e?.env?.CHARTHEART_FIXTURE_PORT).toBe("18080");
    expect(e2e?.env?.CHARTHEART_MACRO_FIXTURE_PORT).toBe("18081");
    expect(e2e?.env?.CHARTHEART_AI_FIXTURE_PORT).toBe("18083");
    expect(e2e?.env?.E2E_COINBASE_FIXTURE_URL).toBe("http://127.0.0.1:18080");
    expect(e2e?.env?.E2E_MACRO_FIXTURE_URL).toBe("http://127.0.0.1:18081");
    expect(e2e?.env?.E2E_AI_FIXTURE_URL).toBe("http://127.0.0.1:18083");
    expect(String(e2e?.env?.E2E_STARTPAGE_BUDGET_MS)).toBe("2500");
    expect(existsSync(join(repoRoot, "e2e", "charts-quant.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "daily-brief.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "auth.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "settings.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "market-pulse.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "macro-regime.spec.ts"))).toBe(true);
    expect(
      existsSync(join(repoRoot, "e2e", "market-snapshot-watchlist.spec.ts")),
    ).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "news-calendar.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "charts.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "charts-alpaca.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "charts-pinets.spec.ts"))).toBe(true);
    expect(
      existsSync(join(repoRoot, "e2e", "charts-strategy-backtest.spec.ts")),
    ).toBe(true);
    expect(existsSync(join(repoRoot, "e2e", "performance.spec.ts"))).toBe(true);
    expect(existsSync(join(repoRoot, "playwright.config.ts"))).toBe(true);

    const pinetsJob = ci.jobs["pinets-addon"];
    expect(pinetsJob).toBeDefined();
    const pinetsRuns = (pinetsJob?.steps ?? [])
      .map((step) => step.run)
      .filter((run): run is string => typeof run === "string")
      .join("\n");
    expect(pinetsRuns).toContain("npm ci");
    expect(pinetsRuns).toContain("npm test");
    expect(pinetsRuns).toContain("verify-pinets-image.mjs");
    expect(pinetsRuns).toContain("generate-pinets-sbom.mjs");
    expect(pinetsRuns).toContain("check-sbom-boundary.mjs");
    expect(ciText).toContain("check-license-boundary.mjs");
  });
});
