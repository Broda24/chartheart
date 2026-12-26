import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tempDirs: string[] = [];

interface ComposeService {
  readonly image?: string;
  readonly build?: unknown;
  readonly command?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  readonly ports?: readonly string[];
  readonly volumes?: readonly string[];
  readonly secrets?: readonly unknown[];
  readonly networks?: readonly string[];
  readonly network_mode?: string;
  readonly read_only?: boolean;
  readonly cap_drop?: readonly string[];
  readonly security_opt?: readonly string[];
  readonly healthcheck?: unknown;
  readonly mem_limit?: string;
  readonly memswap_limit?: string;
  readonly cpus?: number;
  readonly profiles?: readonly string[];
  readonly stop_grace_period?: string;
  readonly depends_on?: Readonly<Record<string, unknown>>;
  readonly restart?: string;
}

interface ComposeDocument {
  readonly name?: string;
  readonly services: Readonly<Record<string, ComposeService>>;
  readonly volumes?: Readonly<Record<string, unknown>>;
  readonly networks?: Readonly<Record<string, unknown>>;
  readonly secrets?: Readonly<Record<string, unknown>>;
}

interface WorkflowJob {
  readonly environment?: string | Record<string, unknown>;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly needs?: string | readonly string[];
  readonly steps?: ReadonlyArray<{ readonly run?: string; readonly uses?: string }>;
}

interface WorkflowDocument {
  readonly permissions?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<Record<string, WorkflowJob>>;
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runNode(script: string, args: readonly string[], cwd = repoRoot) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", script), ...args], {
    cwd,
    encoding: "utf8",
  });
}

function runStepRuns(job: WorkflowJob | undefined): string[] {
  return (job?.steps ?? [])
    .map((step) => step.run)
    .filter((run): run is string => typeof run === "string");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("release version metadata", () => {
  it("uses version 0.4.0 across root, workspace manifests, add-on and Dockerfiles with release notes", () => {
    const rootPackage = JSON.parse(
      readFileSync(join(repoRoot, "package.json"), "utf8"),
    ) as { version?: string };
    expect(rootPackage.version).toBe("0.4.0");

    for (const manifestPath of [
      "apps/server/package.json",
      "apps/web/package.json",
      "apps/worker/package.json",
      "packages/db/package.json",
      "packages/shared/package.json",
      "packages/widget-catalog/package.json",
      "services/pinets-worker/package.json",
      "addons/pinets/package.json",
    ]) {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, manifestPath), "utf8"),
      ) as { version?: string };
      expect(manifest.version, manifestPath).toBe("0.4.0");
    }
    const addonLock = JSON.parse(
      readFileSync(join(repoRoot, "addons", "pinets", "package-lock.json"), "utf8"),
    ) as { version?: string; packages?: Record<string, { version?: string }> };
    expect(addonLock.version).toBe("0.4.0");
    expect(addonLock.packages?.[""]?.version).toBe("0.4.0");

    const dockerfile = readFileSync(join(repoRoot, "deploy", "Dockerfile"), "utf8");
    expect(dockerfile).toMatch(/^ARG VERSION=0\.4\.0$/m);
    const addonDockerfile = readFileSync(
      join(repoRoot, "addons", "pinets", "Dockerfile"),
      "utf8",
    );
    expect(addonDockerfile).toMatch(/^ARG VERSION=0\.4\.0$/m);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.4.0.md"))).toBe(true);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.3.0.md"))).toBe(true);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.2.0.md"))).toBe(true);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.1.0.md"))).toBe(true);

    const valid = runNode("release-meta.mjs", ["--tag", "v0.4.0"]);
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain("valid release v0.4.0");

    const mismatched = runNode("release-meta.mjs", ["--tag", "v0.4.1"]);
    expect(mismatched.status).not.toBe(0);
    expect(mismatched.stderr).toContain("does not match root package.json version");
  });

  it("ships authentic v0.4.0 M3 release notes, gates and ticket 45 documentation without claiming a release", () => {
    const notes = readFileSync(
      join(repoRoot, "docs", "releases", "v0.4.0.md"),
      "utf8",
    );
    for (const expected of [
      "v0.4.0",
      "M3 Quant Workspace",
      "Audit Log",
      "retention",
      "Kill Switch",
      "provider disable",
      "Function",
      "Design",
      "Performance",
      "Security",
      "Operations",
      "recorded during release",
    ]) {
      expect(notes.toLowerCase()).toContain(expected.toLowerCase());
    }
    expect(notes).not.toMatch(/was released on/);
    expect(notes).not.toMatch(/published at .*releases\/tag\/v0\.4\.0/);
    expect(notes).not.toMatch(/ghcr\.io\/broda24\/chartheart@sha256:/);

    const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
    for (const expected of [
      "Quant chart annotations (M3 ticket 43)",
      "chart_annotate",
      "ephemeral",
      "annotations-explain",
      "ticket 45",
      "Audit Log",
      "Kill Switch",
      "CHARTHEART_AUDIT_RETENTION_DAYS",
      "kill-switch",
      "docs/releases/v0.4.0.md",
      "0.4.0",
    ]) {
      expect(readme.toLowerCase()).toContain(expected.toLowerCase());
    }
    const gates = readFileSync(
      join(repoRoot, "docs", "operations", "release-gates.md"),
      "utf8",
    );
    for (const expected of [
      "Ticket 43 — Quant chart annotations",
      "chart_annotate",
      "annotations-explain",
      "annotations-mark",
      "annotations-invalid",
      "Ticket 45",
      "M3 exit gates",
      "Audit Log viewer",
      "Kill Switch",
      "CHARTHEART_AUDIT_RETENTION_DAYS",
      "kill-switch-audit.spec.ts",
      "0.4.0",
    ]) {
      expect(gates.toLowerCase()).toContain(expected.toLowerCase());
    }
    expect(existsSync(join(repoRoot, "e2e", "kill-switch-audit.spec.ts"))).toBe(
      true,
    );
    expect(
      "kill-switch-audit.spec.ts".localeCompare("auth.spec.ts"),
    ).toBeGreaterThan(0);
  });

  it("fails closed when release notes or Dockerfile version are missing", () => {
    const root = makeTempDir("chartheart-release-meta-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "chartheart", version: "0.2.0" }),
      "utf8",
    );
    mkdirSync(join(root, "deploy"), { recursive: true });
    writeFileSync(join(root, "deploy", "Dockerfile"), "ARG VERSION=0.2.0\n", "utf8");
    const missingNotes = runNode("release-meta.mjs", [
      "--tag",
      "v0.2.0",
      "--root",
      root,
    ]);
    expect(missingNotes.status).not.toBe(0);
    expect(missingNotes.stderr).toContain("missing release notes file");

    mkdirSync(join(root, "docs", "releases"), { recursive: true });
    writeFileSync(join(root, "docs", "releases", "v0.2.0.md"), "# Notes\n", "utf8");
    writeFileSync(join(root, "deploy", "Dockerfile"), "ARG VERSION=0.1.0\n", "utf8");
    const mismatchedDocker = runNode("release-meta.mjs", [
      "--tag",
      "v0.2.0",
      "--root",
      root,
    ]);
    expect(mismatchedDocker.status).not.toBe(0);
    expect(mismatchedDocker.stderr).toContain("deploy/Dockerfile ARG VERSION default");
  });
});

describe("release workflow", () => {
  const releaseText = readFileSync(
    join(repoRoot, ".github", "workflows", "release.yml"),
    "utf8",
  );
  const release = parse(releaseText) as WorkflowDocument;
  const ciText = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
  const ci = parse(ciText) as WorkflowDocument;

  it("is triggered only by v*.*.* tag pushes and runs validation first", () => {
    expect(releaseText).toMatch(/^on:\n {2}push:\n {4}tags:\n {6}- "v\*\.\*\.\*"\n/m);
    expect(releaseText).not.toContain("pull_request:");
    expect(releaseText).not.toContain("workflow_dispatch");
    expect(releaseText).not.toContain("branches:");
    expect(releaseText).toContain("release-meta.mjs");
    expect(releaseText).toContain("pnpm verify");
    expect(Object.keys(release.jobs).sort()).toEqual([
      "github-release",
      "publish-image",
      "validate",
      "verify-install",
    ]);
  });

  it("uses least-privilege permissions, protected release environment and no third-party secrets", () => {
    expect(release.permissions).toEqual({ contents: "read" });
    expect(release.jobs.validate?.permissions).toBeUndefined();
    expect(release.jobs["publish-image"]?.permissions).toEqual({
      contents: "read",
      packages: "write",
      "id-token": "write",
    });
    expect(release.jobs["verify-install"]?.permissions).toEqual({
      contents: "read",
      packages: "read",
    });
    expect(release.jobs["github-release"]?.permissions).toEqual({
      contents: "write",
    });
    for (const jobName of ["publish-image", "verify-install", "github-release"]) {
      expect(release.jobs[jobName]?.environment).toBe("release");
    }
    expect(releaseText).not.toContain("pull_request_target");
    expect(releaseText).not.toContain("self-hosted");
    expect(releaseText).not.toContain("write-all");
    for (const match of releaseText.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
      expect(match[1]).toBe("GITHUB_TOKEN");
    }
    expect(release.jobs["github-release"]?.needs).toEqual([
      "validate",
      "publish-image",
      "verify-install",
    ]);
  });

  it("publishes immutable core and AGPL add-on tags, OCI labels, separate SBOMs, Cosign signatures and verified clean install", () => {
    const publishRuns = runStepRuns(release.jobs["publish-image"]).join("\n");
    expect(releaseText).toContain("platforms: linux/amd64");
    expect(releaseText).toMatch(/uses: docker\/build-push-action@v\d+/);
    expect(releaseText).toMatch(/uses: docker\/login-action@v\d+/);
    expect(releaseText).toMatch(/uses: docker\/setup-buildx-action@v\d+/);
    expect(releaseText).toMatch(/uses: actions\/upload-artifact@v\d+/);
    expect(releaseText).toMatch(/uses: actions\/download-artifact@v\d+/);
    expect(releaseText).toContain("org.opencontainers.image.source");
    expect(releaseText).toContain("org.opencontainers.image.revision");
    expect(releaseText).toContain("org.opencontainers.image.version");
    expect(releaseText).toContain("org.opencontainers.image.licenses=AGPL-3.0-only");
    expect(releaseText).toContain("Chartheart PineTS add-on (AGPL-3.0-only)");
    expect(releaseText).toContain("context: ./addons/pinets");
    expect(releaseText).toContain("file: addons/pinets/Dockerfile");
    expect(releaseText).toContain("chartheart-pinets-${{ needs.validate.outputs.version }}.spdx.json");
    expect(releaseText).toContain("release-sbom-pinets");
    expect(releaseText).toContain("scripts/generate-pinets-sbom.mjs");
    expect(releaseText).toContain("scripts/check-sbom-boundary.mjs --mode core");
    expect(releaseText).toContain("scripts/check-sbom-boundary.mjs --mode addon");
    expect(publishRuns).toContain("imagetools inspect");
    expect(publishRuns).toContain("refusing to overwrite");
    expect(releaseText).toMatch(/uses: anchore\/sbom-action@v\d+/);
    expect(releaseText).toContain("format: spdx-json");
    expect(releaseText).toMatch(/uses: sigstore\/cosign-installer@v\d+/);
    expect(releaseText).toContain("cosign sign --yes");
    expect(releaseText).toContain("cosign verify");
    expect(releaseText).toContain('ghcr.io/${owner}/chartheart');
    expect(releaseText).toContain('ghcr.io/${owner}/chartheart-pinets');
    expect(releaseText).toContain('echo "${image}:sha-${short_sha}"');
    expect(releaseText).toContain('if [ "${PRE_RELEASE}" != "true" ]; then');
    expect(releaseText).toContain("release create");
    expect(releaseText).not.toContain("--build");
    expect(releaseText).toContain("--notes-file");
    expect(releaseText).toContain('gh release view "${TAG}" --repo "${GITHUB_REPOSITORY}"');
    expect(releaseText).toContain(
      'release create "${TAG}" "${sbom}" "${pinets_sbom}" --repo "${GITHUB_REPOSITORY}"',
    );
    expect(releaseText).toContain("verify-release-install.mjs");
    expect(releaseText).toContain("verify-pinets-image.mjs");
    expect(releaseText).toContain("compose.release.yaml");
    expect(releaseText).toContain("--pull never");
    expect(releaseText).not.toContain("--build");
    expect(releaseText).toContain("npm ci");
    expect(releaseText).toContain("npm test");

    const verifyInstallRuns = runStepRuns(release.jobs["verify-install"]).join("\n");
    expect(verifyInstallRuns).toContain("pull postgres");
    expect(verifyInstallRuns.indexOf("pull postgres")).toBeLessThan(
      verifyInstallRuns.indexOf("--pull never"),
    );
    expect(verifyInstallRuns).toContain("verify-pinets-image.mjs");
    expect(verifyInstallRuns).toContain('--expected-version "${VERSION}"');

    const installCheck = readFileSync(
      join(repoRoot, "scripts", "verify-release-install.mjs"),
      "utf8",
    );
    for (const expected of [
      "compose.release.yaml",
      "/health",
      "/api/auth/setup",
      "/api/auth/login",
      "/api/settings/providers",
      "/api/market/quote/BTC-USD",
      "/api/market/chart/bars",
      "/api/market/chart/pinets/status",
      "/pinets-addon/index.html",
      "pinets-worker",
      "pinets-preview",
      "core image",
      "chartEquityResponse",
      "Alpaca symbol search metadata",
      "/api/news/calendar",
      "/api/market/chart/workspace",
      "chart workspace",
      "/third-party-notices.txt",
      "HostConfig.Memory",
      "worker-health",
    ]) {
      expect(installCheck).toContain(expected);
    }

    const dockerfile = readFileSync(join(repoRoot, "deploy", "Dockerfile"), "utf8");
    expect(dockerfile).toContain("org.opencontainers.image.source");
    expect(dockerfile).toContain("org.opencontainers.image.revision");
    expect(dockerfile).toContain("org.opencontainers.image.version");
    expect(dockerfile).toContain("org.opencontainers.image.title");
    expect(dockerfile).toContain("org.opencontainers.image.description");
  });

  it("keeps the five required CI checks and adds bundle and license gates to build", () => {
    expect(ci.permissions).toEqual({ contents: "read" });
    for (const required of ["typecheck", "lint", "test", "build", "secret-scan"]) {
      expect(ci.jobs[required]).toBeDefined();
    }
    const buildRuns = runStepRuns(ci.jobs.build).join("\n");
    expect(buildRuns).toContain("pnpm build");
    expect(buildRuns).toContain("pnpm bundle-budget");
    expect(buildRuns).toContain("pnpm license-boundary");
    expect(ci.jobs["compose-smoke"]).toBeDefined();
    expect(ci.jobs.e2e).toBeDefined();
  });
});

describe("manual published-release verification workflow", () => {
  const verifyReleaseText = readFileSync(
    join(repoRoot, ".github", "workflows", "verify-release.yml"),
    "utf8",
  );
  const verifyRelease = parse(verifyReleaseText) as WorkflowDocument;
  const job = verifyRelease.jobs["verify-release-install"];

  it("is a read-only workflow_dispatch with strict immutable image input validation", () => {
    expect(verifyReleaseText).toMatch(
      /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}image_ref:\n/m,
    );
    expect(verifyReleaseText).not.toContain("push:");
    expect(verifyReleaseText).not.toContain("pull_request");
    expect(verifyReleaseText).not.toContain("schedule:");
    expect(verifyRelease.permissions).toEqual({ contents: "read" });
    expect(job?.permissions).toEqual({ contents: "read" });
    expect(verifyReleaseText).not.toMatch(/^\s+[A-Za-z0-9_-]+:\s*write\s*$/m);
    expect(verifyReleaseText).not.toContain("pull_request_target");
    expect(verifyReleaseText).not.toContain("self-hosted");
    expect(verifyReleaseText).not.toContain("secrets.");
    expect(verifyReleaseText).not.toContain("--build");
    expect(verifyReleaseText).toContain("runs-on: ubuntu-latest");
    expect(verifyReleaseText).toContain("ref: main");
    expect(verifyReleaseText).toContain("persist-credentials: false");

    const inputExpressions = [
      ...verifyReleaseText.matchAll(/\$\{\{\s*inputs\.[^}]+\}\}/g),
    ];
    expect(inputExpressions).toHaveLength(1);
    expect(verifyReleaseText).toContain("IMAGE_INPUT: ${{ inputs.image_ref }}");
    for (const run of runStepRuns(job)) {
      expect(run).not.toContain("${{ inputs");
    }
    expect(verifyReleaseText).toContain("ghcr.io/broda24/chartheart@sha256:*");
    expect(verifyReleaseText).toContain('[ "${#digest}" -ne 64 ]');
    expect(verifyReleaseText).toContain("*[!0-9a-f]*");
    expect(verifyReleaseText).toContain(
      "CHARTHEART_IMAGE=ghcr.io/broda24/chartheart@sha256:${digest}",
    );
  });

  it("reproduces clean-host install verification with anonymous pulls and no local build", () => {
    const runs = runStepRuns(job).join("\n");
    expect(runs).toContain("docker pull \"${CHARTHEART_IMAGE}\"");
    expect(runs).toContain("pull postgres");
    expect(runs.indexOf("pull postgres")).toBeLessThan(
      runs.indexOf("--pull never"),
    );
    expect(runs).toContain("up -d --wait --wait-timeout 180 --pull never");
    expect(runs).toContain("node scripts/verify-release-install.mjs");
    expect(runs).toContain("down --volumes --remove-orphans");
    expect(runs).toContain("vault_keyring.json");
    expect(runs).toContain("openssl rand -hex 32");
    expect(runs).toContain("openssl rand -hex 24");
    expect(runs).toContain("::add-mask::");
    expect(runs).not.toContain("docker build");
  });
});

describe("release Compose stack", () => {
  const baseText = readFileSync(join(repoRoot, "compose.yaml"), "utf8");
  const releaseText = readFileSync(join(repoRoot, "compose.release.yaml"), "utf8");
  const base = parse(baseText) as ComposeDocument;
  const release = parse(releaseText) as ComposeDocument;

  it("overrides app/worker with the published GHCR image and pins the separate AGPL add-on image with no build sections", () => {
    expect(release.name).toBe("chartheart");
    expect(Object.keys(release.services).sort()).toEqual([
      "app",
      "pinets-preview",
      "pinets-worker",
      "postgres",
      "worker",
    ]);
    expect(releaseText).not.toMatch(/^\s*build:\s*/m);
    const expectedImage = "${CHARTHEART_IMAGE:-ghcr.io/broda24/chartheart:0.4.0}";
    const expectedPinetsImage =
      "${CHARTHEART_PINETS_IMAGE:-ghcr.io/broda24/chartheart-pinets:0.4.0}";
    expect(release.services.app?.image).toBe(expectedImage);
    expect(release.services.worker?.image).toBe(expectedImage);
    expect(release.services["pinets-worker"]?.image).toBe(expectedPinetsImage);
    expect(release.services["pinets-preview"]?.image).toBe(expectedPinetsImage);
    expect(release.services.postgres?.image).toBe("postgres:17-alpine");
    expect(release.services.app?.build).toBeUndefined();
    expect(release.services.worker?.build).toBeUndefined();
    expect(release.services["pinets-worker"]?.build).toBeUndefined();
    expect(release.services["pinets-preview"]?.build).toBeUndefined();
    for (const serviceName of ["pinets-worker", "pinets-preview"] as const) {
      expect(release.services[serviceName]?.profiles).toEqual(["pinets"]);
      expect(base.services[serviceName]?.image).toBe("chartheart-pinets:local");
      expect(base.services[serviceName]?.profiles).toEqual(["pinets"]);
    }
    expect(releaseText).not.toContain("compose.e2e");
    expect(releaseText).not.toContain("coinbase-fixture");
    expect(releaseText).not.toContain("ai-fixture");
    expect(releaseText).toContain("https://api.coinbase.com");
  });

  it("preserves caps, ports, environments, secrets, healthchecks and commands from compose.yaml", () => {
    expect(release.services.postgres?.mem_limit).toBe("768m");
    expect(release.services.app?.mem_limit).toBe("768m");
    expect(release.services.worker?.mem_limit).toBe("512m");
    expect(release.services["pinets-worker"]?.mem_limit).toBe("768m");
    expect(release.services.postgres?.memswap_limit).toBe("768m");
    expect(release.services.app?.memswap_limit).toBe("768m");
    expect(release.services.worker?.memswap_limit).toBe("512m");
    expect(release.services["pinets-worker"]?.memswap_limit).toBe("768m");
    expect(release.services["pinets-worker"]?.cpus).toBe(1);
    expect(release.services["pinets-preview"]?.mem_limit).toBe("256m");
    expect(release.services["pinets-preview"]?.cpus).toBe(0.5);
    for (const serviceName of [
      "postgres",
      "app",
      "worker",
      "pinets-worker",
      "pinets-preview",
    ] as const) {
      const baseService = base.services[serviceName];
      const releaseService = release.services[serviceName];
      expect(releaseService?.mem_limit).toBe(baseService?.mem_limit);
      expect(releaseService?.memswap_limit).toBe(baseService?.memswap_limit);
      expect(releaseService?.command).toEqual(baseService?.command);
      expect(releaseService?.environment).toEqual(baseService?.environment);
      expect(releaseService?.ports).toEqual(baseService?.ports);
      expect(releaseService?.volumes).toEqual(baseService?.volumes);
      expect(releaseService?.secrets).toEqual(baseService?.secrets);
      expect(releaseService?.healthcheck).toEqual(baseService?.healthcheck);
      expect(releaseService?.depends_on).toEqual(baseService?.depends_on);
      expect(releaseService?.networks).toEqual(baseService?.networks);
      expect(releaseService?.restart).toBe(baseService?.restart);
      expect(releaseService?.stop_grace_period).toBe(baseService?.stop_grace_period);
    }
    expect(release.services["pinets-worker"]?.ports).toBeUndefined();
    expect(release.services["pinets-worker"]?.secrets).toBeUndefined();
    expect(release.services["pinets-preview"]?.ports).toBeUndefined();
    expect(release.services["pinets-preview"]?.secrets).toBeUndefined();
    expect(release.services["pinets-worker"]?.network_mode).toBe("none");
    expect(release.services["pinets-worker"]?.read_only).toBe(true);
    expect(release.services["pinets-worker"]?.cap_drop).toEqual(["ALL"]);
    expect(release.volumes).toEqual(base.volumes);
    expect(release.networks).toEqual(base.networks);
    expect(release.secrets).toEqual(base.secrets);
  });
});

describe("M0 gate scripts and documentation", () => {
  it("enforces the core AGPL license boundary", () => {
    const pass = runNode("check-license-boundary.mjs", ["--root", repoRoot]);
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain("license-boundary: PASS");

    const root = makeTempDir("chartheart-license-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "chartheart",
        dependencies: { pinets: "1.0.0" },
      }),
      "utf8",
    );
    writeFileSync(
      join(root, "pnpm-lock.yaml"),
      "packages:\n  pinets@1.0.0:\n    resolution: {integrity: sha512-test}\n",
      "utf8",
    );
    const fail = runNode("check-license-boundary.mjs", ["--root", root]);
    expect(fail.status).not.toBe(0);
    expect(fail.stderr).toContain("forbidden optional AGPL packages");
  });

  it("enforces the shell + Market Pulse gzip budget", () => {
    const smallDist = makeTempDir("chartheart-budget-small-");
    mkdirSync(join(smallDist, "assets"), { recursive: true });
    writeFileSync(
      join(smallDist, "index.html"),
      '<div id="root"></div><script type="module" src="/assets/main.js"></script>',
      "utf8",
    );
    writeFileSync(
      join(smallDist, "assets", "main.js"),
      'console.log("chartheart");\n',
      "utf8",
    );
    const pass = runNode("check-bundle-budget.mjs", [
      "--dist-dir",
      smallDist,
      "--budget-bytes",
      "300000",
    ]);
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain("shell+Market Pulse");

    const largeDist = makeTempDir("chartheart-budget-large-");
    mkdirSync(join(largeDist, "assets"), { recursive: true });
    writeFileSync(
      join(largeDist, "index.html"),
      '<script type="module" src="/assets/main.js"></script>',
      "utf8",
    );
    writeFileSync(
      join(largeDist, "assets", "main.js"),
      randomBytes(310_000),
    );
    const fail = runNode("check-bundle-budget.mjs", [
      "--dist-dir",
      largeDist,
      "--budget-bytes",
      "300000",
    ]);
    expect(fail.status).not.toBe(0);
    expect(fail.stderr).toContain("gzip budget exceeded");
  });

  it("enforces the lazy Chart route gzip budget and detects eagerly referenced chart chunks", () => {
    const passDist = makeTempDir("chartheart-chart-budget-pass-");
    mkdirSync(join(passDist, "assets"), { recursive: true });
    mkdirSync(join(passDist, ".vite"), { recursive: true });
    writeFileSync(
      join(passDist, "index.html"),
      '<div id="root"></div><script type="module" src="/assets/index.js"></script>',
      "utf8",
    );
    writeFileSync(join(passDist, "assets", "index.js"), "console.log('shell');\n");
    writeFileSync(
      join(passDist, "assets", "ChartsWorkspace-abc.js"),
      "console.log('lazy chart');\n",
    );
    writeFileSync(
      join(passDist, ".vite", "manifest.json"),
      JSON.stringify({
        "index.html": {
          file: "assets/index.js",
          isEntry: true,
          dynamicImports: ["src/chart/ChartsWorkspace.tsx"],
        },
        "src/chart/ChartsWorkspace.tsx": {
          file: "assets/ChartsWorkspace-abc.js",
          isDynamicEntry: true,
          imports: ["index.html"],
        },
      }),
      "utf8",
    );
    const pass = runNode("check-bundle-budget.mjs", ["--dist-dir", passDist]);
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain("shell+Market Pulse");
    expect(pass.stdout).toContain("chart route");
    expect(pass.stdout).toContain("ChartsWorkspace-abc.js");

    const failDist = makeTempDir("chartheart-chart-budget-fail-");
    mkdirSync(join(failDist, "assets"), { recursive: true });
    mkdirSync(join(failDist, ".vite"), { recursive: true });
    writeFileSync(
      join(failDist, "index.html"),
      '<script type="module" src="/assets/index.js"></script>',
      "utf8",
    );
    writeFileSync(join(failDist, "assets", "index.js"), "console.log('shell');\n");
    writeFileSync(
      join(failDist, "assets", "ChartsWorkspace-large.js"),
      randomBytes(660_000),
    );
    writeFileSync(
      join(failDist, ".vite", "manifest.json"),
      JSON.stringify({
        "index.html": {
          file: "assets/index.js",
          isEntry: true,
          dynamicImports: ["src/chart/ChartsWorkspace.tsx"],
        },
        "src/chart/ChartsWorkspace.tsx": {
          file: "assets/ChartsWorkspace-large.js",
          isDynamicEntry: true,
          imports: ["index.html"],
        },
      }),
      "utf8",
    );
    const overBudget = runNode("check-bundle-budget.mjs", [
      "--dist-dir",
      failDist,
    ]);
    expect(overBudget.status).not.toBe(0);
    expect(overBudget.stderr).toContain("chart route gzip budget exceeded");

    const eagerDist = makeTempDir("chartheart-chart-budget-eager-");
    mkdirSync(join(eagerDist, "assets"), { recursive: true });
    mkdirSync(join(eagerDist, ".vite"), { recursive: true });
    writeFileSync(
      join(eagerDist, "index.html"),
      '<script type="module" src="/assets/index.js"></script>' +
        '<link rel="modulepreload" href="/assets/ChartsWorkspace-abc.js">',
      "utf8",
    );
    writeFileSync(join(eagerDist, "assets", "index.js"), "console.log('shell');\n");
    writeFileSync(
      join(eagerDist, "assets", "ChartsWorkspace-abc.js"),
      "console.log('lazy chart');\n",
    );
    const eager = runNode("check-bundle-budget.mjs", ["--dist-dir", eagerDist]);
    expect(eager.status).not.toBe(0);
    expect(eager.stderr).toContain("would load eagerly");
    writeFileSync(
      join(eagerDist, ".vite", "manifest.json"),
      JSON.stringify({
        "index.html": {
          file: "assets/index.js",
          isEntry: true,
          dynamicImports: ["src/chart/ChartsWorkspace.tsx"],
        },
        "src/chart/ChartsWorkspace.tsx": {
          file: "assets/ChartsWorkspace-abc.js",
          isDynamicEntry: true,
          imports: ["index.html"],
        },
      }),
      "utf8",
    );
    const eagerManifest = runNode("check-bundle-budget.mjs", [
      "--dist-dir",
      eagerDist,
    ]);
    expect(eagerManifest.status).not.toBe(0);
    expect(eagerManifest.stderr).toContain("would load eagerly");
  });

  it("pins Vela versions and ships attribution, NOTICE and LICENSE with the core image and web distribution", () => {
    const webPackage = JSON.parse(
      readFileSync(join(repoRoot, "apps", "web", "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(webPackage.dependencies?.["@luxalgo/vela"]).toBe("0.11.7");
    expect(webPackage.dependencies?.["@luxalgo/vela-ui"]).toBe("0.4.7");
    expect(webPackage.dependencies?.["@luxalgo/vela-pinets"]).toBeUndefined();
    expect(webPackage.dependencies?.pinets).toBeUndefined();

    const addonPackage = JSON.parse(
      readFileSync(join(repoRoot, "addons", "pinets", "package.json"), "utf8"),
    ) as { license?: string; dependencies?: Record<string, string> };
    expect(addonPackage.license).toBe("AGPL-3.0-only");
    expect(addonPackage.dependencies?.["@luxalgo/vela"]).toBe("0.11.7");
    expect(addonPackage.dependencies?.["@luxalgo/vela-ui"]).toBe("0.4.7");
    expect(addonPackage.dependencies?.["@luxalgo/vela-pinets"]).toBe("0.3.8");
    expect(addonPackage.dependencies?.pinets).toBe("0.13.2");

    for (const [path, expected] of [
      ["THIRD-PARTY-NOTICES.md", ["Vela", "LuxAlgo", "ATTRIBUTION REQUIREMENT"]],
      ["licenses/vela/LICENSE", ["Apache License", "Version 2.0"]],
      ["licenses/vela/NOTICE", ["ATTRIBUTION REQUIREMENT", "LuxAlgo"]],
      ["apps/web/public/third-party-notices.txt", ["Vela", "LuxAlgo"]],
      ["apps/web/public/vela-NOTICE.txt", ["LuxAlgo"]],
      ["apps/web/public/vela-LICENSE.txt", ["Apache License"]],
      ["addons/pinets/LICENSE", ["GNU AFFERO GENERAL PUBLIC LICENSE", "Version 3"]],
      [
        "addons/pinets/NOTICE",
        [
          "AGPL-3.0-only",
          "LuxAlgo",
          "ATTRIBUTION REQUIREMENT",
          "pinets",
          "@luxalgo/vela-pinets",
          "https://github.com/Broda24/chartheart",
        ],
      ],
      ["addons/pinets/VELA-LICENSE", ["Apache License", "Version 2.0"]],
      ["addons/pinets/VELA-NOTICE", ["LuxAlgo", "ATTRIBUTION REQUIREMENT"]],
    ] as const) {
      expect(existsSync(join(repoRoot, path))).toBe(true);
      const text = readFileSync(join(repoRoot, path), "utf8");
      for (const marker of expected) {
        expect(text, path).toContain(marker);
      }
    }

    const dockerfile = readFileSync(join(repoRoot, "deploy", "Dockerfile"), "utf8");
    expect(dockerfile).toContain("COPY THIRD-PARTY-NOTICES.md ./");
    expect(dockerfile).toContain("COPY licenses ./licenses");
    expect(dockerfile).not.toContain("addons");
    expect(dockerfile).not.toContain("pinets-worker");
    expect(dockerfile).not.toContain("@luxalgo/vela-pinets");
    expect(readFileSync(join(repoRoot, ".dockerignore"), "utf8")).toContain("addons");
    expect(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8")).not.toContain(
      "addons",
    );
    expect(existsSync(join(repoRoot, "addons", "pinets", "package-lock.json"))).toBe(
      true,
    );

    const workspaceSources = [
      "apps/web/src/chart/ChartsWorkspace.tsx",
      "apps/web/src/chart/ChartWorkspaceSurface.tsx",
      "apps/web/src/chart/PineAddonPanel.tsx",
    ]
      .map((path) => readFileSync(join(repoRoot, path), "utf8"))
      .join("\n");
    for (const marker of [
      "https://velacharts.dev",
      "Vela™",
      "/third-party-notices.txt",
      "setTheme",
      "chartheartVelaTheme",
      "AGPL-3.0-only",
      "Load AGPL Pine preview (opt-in)",
    ]) {
      expect(workspaceSources).toContain(marker);
    }
  });

  it("configures grouped Vela/Pine Dependabot updates for core and add-on lockfiles and documents the policy", () => {
    const dependabotText = readFileSync(
      join(repoRoot, ".github", "dependabot.yml"),
      "utf8",
    );
    expect(dependabotText).toContain("vela-pine:");
    expect(dependabotText).toContain('"@luxalgo/*"');
    expect(dependabotText).toContain('"pinets"');
    const dependabot = parse(dependabotText) as {
      updates?: Array<{
        "package-ecosystem"?: string;
        directory?: string;
        groups?: Record<string, { patterns?: readonly string[] }>;
      }>;
    };
    const npmUpdates = (dependabot.updates ?? []).filter(
      (update) => update["package-ecosystem"] === "npm",
    );
    expect(npmUpdates.map((update) => update.directory).sort()).toEqual([
      "/",
      "/addons/pinets",
    ]);
    for (const update of npmUpdates) {
      expect(update.groups?.["vela-pine"]?.patterns).toEqual([
        "@luxalgo/*",
        "pinets",
      ]);
    }
    const policy = readFileSync(
      join(repoRoot, "docs", "operations", "dependency-updates.md"),
      "utf8",
    );
    for (const expected of [
      "Dependabot",
      "Vela/Pine",
      "vela-pine",
      "green",
      "Red blocks",
      "auto-merge",
      "pnpm-lock.yaml",
      "package-lock.json",
      "addons/pinets",
      "pinets-worker",
      "pinets-preview",
      "digest",
    ]) {
      expect(policy.toLowerCase()).toContain(expected.toLowerCase());
    }
  });

  it("ships the M0 gate documentation, release notes and design gate", () => {
    const releaseNotes = readFileSync(
      join(repoRoot, "docs", "releases", "v0.1.0.md"),
      "utf8",
    );
    for (const expected of [
      "v0.1.0",
      "M0 Walking Skeleton",
      "Function",
      "Design",
      "Performance",
      "Security",
      "Operations",
      "768 MB",
      "512 MB",
      "linux/amd64",
      "SBOM",
      "Cosign",
    ]) {
      expect(releaseNotes).toContain(expected);
    }

    const gates = readFileSync(
      join(repoRoot, "docs", "operations", "release-gates.md"),
      "utf8",
    );
    for (const expected of [
      "Function",
      "Design",
      "Performance",
      "Security",
      "Operations",
      "1366×768",
      "1920×1080",
      "79,044 B",
      "2,048 MB",
      "compose-smoke",
      "design-gate.spec.ts",
      "pinets",
      "@luxalgo/vela-pinets",
      "mock production data path",
      "release environment",
    ]) {
      expect(gates).toContain(expected);
    }

    const install = readFileSync(
      join(repoRoot, "docs", "operations", "release-install.md"),
      "utf8",
    );
    for (const expected of [
      "compose.release.yaml",
      "GHCR",
      "vault_keyring.json",
      "setup_token",
      "Upgrade path",
      "public",
      "cosign verify",
      "verify-release.yml",
      "gh workflow run verify-release.yml",
    ]) {
      expect(install).toContain(expected);
    }

    const arcane = readFileSync(
      join(repoRoot, "docs", "operations", "arcane-updates.md"),
      "utf8",
    );
    for (const expected of [
      "no auto-deploy",
      "ARCANE_AUTO_UPDATE=false",
      "Click update",
      "Proxmox snapshot",
      "Rollback",
      "vault keyring",
      "Keyring",
    ]) {
      expect(arcane.toLowerCase()).toContain(expected.toLowerCase());
    }

    const designGate = readFileSync(
      join(repoRoot, "e2e", "design-gate.spec.ts"),
      "utf8",
    );
    for (const expected of [
      "1366",
      "768",
      "1920",
      "1080",
      "dark",
      "light",
      "Sign in to Chartheart",
      "Provider settings",
      "Market Pulse",
      "scrollWidth",
      "data-theme",
      "normalizeColor",
      "bodyBackgroundColor",
      "Switch to light theme",
      "Switch to dark theme",
      "verifyThemeContrast",
      "verifyKeyboardAndFocus",
      "news-calendar",
    ]) {
      expect(designGate).toContain(expected);
    }
  });

  it("ships the M1 release notes, gate evidence, news calendar E2E and performance budget", () => {
    const m1Notes = readFileSync(
      join(repoRoot, "docs", "releases", "v0.2.0.md"),
      "utf8",
    );
    for (const expected of [
      "v0.2.0",
      "M1 Market Pulse",
      "Market Pulse",
      "News",
      "release calendar",
      "Function",
      "Design",
      "Performance",
      "Security",
      "Operations",
      "2.5 s",
      "orchestrator",
      "tag",
      "digest",
    ]) {
      expect(m1Notes.toLowerCase()).toContain(expected.toLowerCase());
    }
    expect(m1Notes).not.toMatch(/published at .*releases\/tag\/v0\.2\.0/);

    const gates = readFileSync(
      join(repoRoot, "docs", "operations", "release-gates.md"),
      "utf8",
    );
    for (const expected of [
      "M1",
      "M1 Market Pulse",
      "news-calendar.spec.ts",
      "performance.spec.ts",
      "2.5 s",
      "2,500",
      "/api/news/calendar",
      "optional-key",
      "BLS",
      "BEA",
    ]) {
      expect(gates.toLowerCase()).toContain(expected.toLowerCase());
    }

    for (const spec of [
      "news-calendar.spec.ts",
      "performance.spec.ts",
      "design-gate.spec.ts",
    ]) {
      expect(existsSync(join(repoRoot, "e2e", spec))).toBe(true);
    }
    const performanceSpec = readFileSync(
      join(repoRoot, "e2e", "performance.spec.ts"),
      "utf8",
    );
    expect(performanceSpec).toContain("2500");
    expect(performanceSpec).toContain("E2E_STARTPAGE_BUDGET_MS");
    expect(performanceSpec).toContain("news-calendar");

    const smokeScript = readFileSync(
      join(repoRoot, "scripts", "compose-smoke.mjs"),
      "utf8",
    );
    expect(smokeScript).toContain("/api/news/calendar");
    expect(smokeScript).toContain("/api/quant/daily-brief");
    expect(smokeScript).toContain("/api/market/chart/workspace");
    expect(smokeScript).toContain("chart_workspaces");
    expect(smokeScript).toContain("BLS optional API key is not configured");
    expect(smokeScript).toContain("BEA API UserID is not configured");
    expect(smokeScript).toContain("Alpaca BYOK chart history/search/stream/errors");
    expect(existsSync(join(repoRoot, "e2e", "charts-alpaca.spec.ts"))).toBe(true);
  });

  it("ships M2 v0.3.0 release notes, gates, add-on boundary checks, SBOM checks and Pine preview E2E", () => {
    const m2Notes = readFileSync(
      join(repoRoot, "docs", "releases", "v0.3.0.md"),
      "utf8",
    );
    for (const expected of [
      "v0.3.0",
      "M2 Chart Workspace",
      "PineTS",
      "AGPL-3.0-only",
      "pinets-worker",
      "Function",
      "Design",
      "Performance",
      "Security",
      "Operations",
      "51866286273",
      "sha256:55854c8f38e71880d0010eefd56460adfc2499e07fa132c212258432f59f6790",
      "sha256:8e45e551d3406be21ba1cb87df9c5a062adad5287eb17aaf185252d179a2a8b2",
      "chartheart-pinets",
      "release-sbom-pinets",
      "charts-pinets.spec.ts",
    ]) {
      expect(m2Notes.toLowerCase()).toContain(expected.toLowerCase());
    }
    expect(m2Notes).not.toMatch(/published at .*releases\/tag\/v0\.3\.0/);
    expect(m2Notes).not.toContain("finalized and recorded by the orchestrator");

    const gates = readFileSync(
      join(repoRoot, "docs", "operations", "release-gates.md"),
      "utf8",
    );
    for (const expected of [
      "M2 Chart Workspace",
      "v0.3.0",
      "tickets 34–39",
      "pinets-worker",
      "AGPL-3.0-only",
      "PineWorkerEngine",
      "worker-src 'self'",
      "charts-pinets.spec.ts",
      "check-sbom-boundary",
      "chartheart-pinets",
      "2.75 GB",
    ]) {
      expect(gates.toLowerCase()).toContain(expected.toLowerCase());
    }

    const pinetsSpec = readFileSync(
      join(repoRoot, "e2e", "charts-pinets.spec.ts"),
      "utf8",
    );
    for (const expected of [
      "pinets-addon-optin",
      "pinets-script-error",
      "data-strategy-trades",
      "data-indicator-plots",
      "worker-src 'self'",
      "forbiddenRequests",
      "allow-same-origin",
      "Chartheart EMA 20",
      "Chartheart EMA Cross",
    ]) {
      expect(pinetsSpec).toContain(expected);
    }

    expect(
      existsSync(join(repoRoot, "addons", "pinets", "scripts", "check-addon.mjs")),
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, "scripts", "verify-pinets-image.mjs")),
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, "scripts", "check-sbom-boundary.mjs")),
    ).toBe(true);
    expect(
      existsSync(join(repoRoot, "scripts", "generate-pinets-sbom.mjs")),
    ).toBe(true);

    const sbomCore = makeTempDir("chartheart-sbom-core-");
    const coreSbom = join(sbomCore, "core.spdx.json");
    writeFileSync(
      coreSbom,
      JSON.stringify({
        spdxVersion: "SPDX-2.3",
        packages: [
          { name: "@luxalgo/vela", versionInfo: "0.11.7" },
          { name: "fastify", versionInfo: "5.12.10" },
          // Core workspace placeholder must not trigger the AGPL boundary:
          // its scoped name contains "pinets", but it is not the pinets package.
          {
            name: "@chartheart/pinets-worker",
            versionInfo: "0.3.0",
            externalRefs: [
              {
                referenceCategory: "SECURITY",
                referenceType: "cpe23Type",
                referenceLocator:
                  "cpe:2.3:a:\\@chartheart\\/pinets_worker:\\@chartheart\\/pinets-worker:0.3.0:*:*:*:*:*:*:*",
              },
              {
                referenceCategory: "PACKAGE-MANAGER",
                referenceType: "purl",
                referenceLocator: "pkg:npm/%40chartheart/pinets-worker@0.3.0",
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const corePass = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "core",
      "--file",
      coreSbom,
    ]);
    expect(corePass.status).toBe(0);
    expect(corePass.stdout).toContain("no PineTS packages");

    const contaminatedCore = join(sbomCore, "core-bad.spdx.json");
    writeFileSync(
      contaminatedCore,
      JSON.stringify({
        spdxVersion: "SPDX-2.3",
        packages: [
          { name: "@luxalgo/vela", versionInfo: "0.11.7" },
          {
            name: "pinets",
            versionInfo: "0.13.2",
            externalRefs: [
              {
                referenceCategory: "PACKAGE-MANAGER",
                referenceType: "purl",
                referenceLocator: "pkg:npm/pinets@0.13.2",
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const coreFail = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "core",
      "--file",
      contaminatedCore,
    ]);
    expect(coreFail.status).not.toBe(0);
    expect(coreFail.stderr).toContain("forbidden PineTS packages");

    const contaminatedScoped = join(sbomCore, "core-bad-scoped.spdx.json");
    writeFileSync(
      contaminatedScoped,
      JSON.stringify({
        spdxVersion: "SPDX-2.3",
        packages: [
          {
            name: "@luxalgo/vela-pinets",
            versionInfo: "0.3.8",
            externalRefs: [
              {
                referenceCategory: "PACKAGE-MANAGER",
                referenceType: "purl",
                referenceLocator: "pkg:npm/%40luxalgo/vela-pinets@0.3.8",
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const coreFailScoped = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "core",
      "--file",
      contaminatedScoped,
    ]);
    expect(coreFailScoped.status).not.toBe(0);
    expect(coreFailScoped.stderr).toContain("forbidden PineTS packages");

    const addonSbom = join(sbomCore, "addon.spdx.json");
    writeFileSync(
      addonSbom,
      JSON.stringify({
        spdxVersion: "SPDX-2.3",
        packages: [
          { name: "pinets", versionInfo: "0.13.2", licenseConcluded: "AGPL-3.0-only" },
          { name: "@luxalgo/vela-pinets", versionInfo: "0.3.8" },
        ],
      }),
      "utf8",
    );
    const addonPass = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "addon",
      "--file",
      addonSbom,
    ]);
    expect(addonPass.status).toBe(0);
    expect(addonPass.stdout).toContain("AGPL-3.0-only");

    const addonMissing = join(sbomCore, "addon-bad.spdx.json");
    writeFileSync(
      addonMissing,
      JSON.stringify({ spdxVersion: "SPDX-2.3", packages: [{ name: "fastify" }] }),
      "utf8",
    );
    const addonFail = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "addon",
      "--file",
      addonMissing,
    ]);
    expect(addonFail.status).not.toBe(0);
    expect(addonFail.stderr).toContain("missing the expected PineTS packages");

    const generatedAddon = join(sbomCore, "chartheart-pinets-generated.spdx.json");
    const generate = runNode("generate-pinets-sbom.mjs", [
      "--output",
      generatedAddon,
    ]);
    expect(generate.status).toBe(0);
    expect(generate.stdout).toContain("SPDX-2.3");
    expect(generate.stdout).toContain("license=AGPL-3.0-only");
    const generatedPass = runNode("check-sbom-boundary.mjs", [
      "--mode",
      "addon",
      "--file",
      generatedAddon,
    ]);
    expect(generatedPass.status).toBe(0);
    expect(generatedPass.stdout).toContain("AGPL-3.0-only");
  });
});
