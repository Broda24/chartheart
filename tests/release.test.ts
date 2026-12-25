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
  readonly healthcheck?: unknown;
  readonly mem_limit?: string;
  readonly memswap_limit?: string;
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
  it("uses version 0.2.0 across root, workspace manifests and Dockerfile with release notes", () => {
    const rootPackage = JSON.parse(
      readFileSync(join(repoRoot, "package.json"), "utf8"),
    ) as { version?: string };
    expect(rootPackage.version).toBe("0.2.0");

    for (const manifestPath of [
      "apps/server/package.json",
      "apps/web/package.json",
      "apps/worker/package.json",
      "packages/db/package.json",
      "packages/shared/package.json",
      "packages/widget-catalog/package.json",
      "services/pinets-worker/package.json",
    ]) {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, manifestPath), "utf8"),
      ) as { version?: string };
      expect(manifest.version, manifestPath).toBe("0.2.0");
    }

    const dockerfile = readFileSync(join(repoRoot, "deploy", "Dockerfile"), "utf8");
    expect(dockerfile).toMatch(/^ARG VERSION=0\.2\.0$/m);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.2.0.md"))).toBe(true);
    expect(existsSync(join(repoRoot, "docs", "releases", "v0.1.0.md"))).toBe(true);

    const valid = runNode("release-meta.mjs", ["--tag", "v0.2.0"]);
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain("valid release v0.2.0");

    const mismatched = runNode("release-meta.mjs", ["--tag", "v0.2.1"]);
    expect(mismatched.status).not.toBe(0);
    expect(mismatched.stderr).toContain("does not match root package.json version");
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

  it("publishes immutable tags, OCI labels, SBOM, Cosign signature and verified clean install", () => {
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
    expect(publishRuns).toContain("imagetools inspect");
    expect(publishRuns).toContain("refusing to overwrite");
    expect(releaseText).toMatch(/uses: anchore\/sbom-action@v\d+/);
    expect(releaseText).toContain("format: spdx-json");
    expect(releaseText).toMatch(/uses: sigstore\/cosign-installer@v\d+/);
    expect(releaseText).toContain("cosign sign --yes");
    expect(releaseText).toContain("cosign verify");
    expect(releaseText).toContain('ghcr.io/${owner}/chartheart');
    expect(releaseText).toContain('echo "${image}:sha-${short_sha}"');
    expect(releaseText).toContain('if [ "${PRE_RELEASE}" != "true" ]; then');
    expect(releaseText).toContain("release create");
    expect(releaseText).not.toContain("--build");
    expect(releaseText).toContain("--notes-file");
    expect(releaseText).toContain('gh release view "${TAG}" --repo "${GITHUB_REPOSITORY}"');
    expect(releaseText).toContain(
      'release create "${TAG}" "${sbom}" --repo "${GITHUB_REPOSITORY}"',
    );
    expect(releaseText).toContain("verify-release-install.mjs");
    expect(releaseText).toContain("compose.release.yaml");
    expect(releaseText).toContain("--pull never");
    expect(releaseText).not.toContain("--build");

    const verifyInstallRuns = runStepRuns(release.jobs["verify-install"]).join("\n");
    expect(verifyInstallRuns).toContain("pull postgres");
    expect(verifyInstallRuns.indexOf("pull postgres")).toBeLessThan(
      verifyInstallRuns.indexOf("--pull never"),
    );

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

  it("overrides app/worker with the published GHCR image and no build section", () => {
    expect(release.name).toBe("chartheart");
    expect(Object.keys(release.services).sort()).toEqual(["app", "postgres", "worker"]);
    expect(releaseText).not.toMatch(/^\s*build:\s*/m);
    const expectedImage = "${CHARTHEART_IMAGE:-ghcr.io/broda24/chartheart:0.2.0}";
    expect(release.services.app?.image).toBe(expectedImage);
    expect(release.services.worker?.image).toBe(expectedImage);
    expect(release.services.postgres?.image).toBe("postgres:17-alpine");
    expect(release.services.app?.build).toBeUndefined();
    expect(release.services.worker?.build).toBeUndefined();
    expect(releaseText).not.toContain("compose.e2e");
    expect(releaseText).not.toContain("coinbase-fixture");
    expect(releaseText).toContain("https://api.coinbase.com");
  });

  it("preserves caps, ports, environments, secrets, healthchecks and commands from compose.yaml", () => {
    expect(release.services.postgres?.mem_limit).toBe("768m");
    expect(release.services.app?.mem_limit).toBe("768m");
    expect(release.services.worker?.mem_limit).toBe("512m");
    expect(release.services.postgres?.memswap_limit).toBe("768m");
    expect(release.services.app?.memswap_limit).toBe("768m");
    expect(release.services.worker?.memswap_limit).toBe("512m");
    for (const serviceName of ["postgres", "app", "worker"] as const) {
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

    for (const [path, expected] of [
      ["THIRD-PARTY-NOTICES.md", ["Vela", "LuxAlgo", "ATTRIBUTION REQUIREMENT"]],
      ["licenses/vela/LICENSE", ["Apache License", "Version 2.0"]],
      ["licenses/vela/NOTICE", ["ATTRIBUTION REQUIREMENT", "LuxAlgo"]],
      ["apps/web/public/third-party-notices.txt", ["Vela", "LuxAlgo"]],
      ["apps/web/public/vela-NOTICE.txt", ["LuxAlgo"]],
      ["apps/web/public/vela-LICENSE.txt", ["Apache License"]],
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

    const workspaceSources = [
      "apps/web/src/chart/ChartsWorkspace.tsx",
      "apps/web/src/chart/ChartWorkspaceSurface.tsx",
    ]
      .map((path) => readFileSync(join(repoRoot, path), "utf8"))
      .join("\n");
    for (const marker of [
      "https://velacharts.dev",
      "Vela™",
      "/third-party-notices.txt",
      "setTheme",
      "chartheartVelaTheme",
    ]) {
      expect(workspaceSources).toContain(marker);
    }
  });

  it("configures grouped Vela/Pine Dependabot updates and documents the policy", () => {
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
        groups?: Record<string, { patterns?: readonly string[] }>;
      }>;
    };
    const npmUpdate = dependabot.updates?.find(
      (update) => update["package-ecosystem"] === "npm",
    );
    expect(npmUpdate?.groups?.["vela-pine"]?.patterns).toEqual([
      "@luxalgo/*",
      "pinets",
    ]);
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
    expect(smokeScript).toContain("/api/market/chart/workspace");
    expect(smokeScript).toContain("chart_workspaces");
    expect(smokeScript).toContain("BLS optional API key is not configured");
    expect(smokeScript).toContain("BEA API UserID is not configured");
    expect(smokeScript).toContain("Alpaca BYOK chart history/search/stream/errors");
    expect(existsSync(join(repoRoot, "e2e", "charts-alpaca.spec.ts"))).toBe(true);
  });
});
