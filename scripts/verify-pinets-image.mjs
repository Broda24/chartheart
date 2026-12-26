#!/usr/bin/env node
/**
 * Verifies a built/published optional AGPL-3.0-only PineTS add-on image:
 * OCI labels, non-root user, memory/CPU run caps, /health metadata, LICENSE,
 * NOTICE, SOURCE, self-hosted worker asset, static traversal/method guards
 * and absence of core DB/vault secrets or environment.
 *
 * Requires Docker. Used by CI (`pinets-addon` job) and the release workflow.
 * The temporary verification container publishes a loopback-only port for
 * host HTTP checks; the production Compose service itself publishes no port.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const seccompProfilePath = resolve(repoRoot, "deploy", "pinets-seccomp.json");

function parseArgs(argv) {
  const options = {
    image: null,
    expectedVersion: null,
    port: 18090,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--image") {
      options.image = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--expected-version") {
      options.expectedVersion = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--port") {
      options.port = Number(argv[index + 1] ?? "18090");
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/verify-pinets-image.mjs --image REF --expected-version X.Y.Z [--port 18090]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (options.image === null || options.image.length === 0) {
    throw new Error("--image is required");
  }
  if (options.expectedVersion === null || options.expectedVersion.length === 0) {
    throw new Error("--expected-version is required");
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) {
    throw new Error("--port must be an integer between 1024 and 65535");
  }
  return options;
}

function invoke(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
  });
  if (result.error) {
    throw new Error(`cannot execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim().slice(-2_000);
    throw new Error(`${command} ${args[0] ?? ""} exited ${String(result.status)}: ${detail}`);
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runOut(command, args, options = {}) {
  return invoke(command, args, options).stdout.trim();
}

function fail(message) {
  throw new Error(message);
}

async function fetchText(url, init = {}) {
  let response;
  try {
    response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      ...init,
    });
  } catch (error) {
    fail(`request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await response.text();
  return { status: response.status, headers: response.headers, body };
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label} did not return JSON`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const labels = parseJson(
    runOut("docker", [
      "image",
      "inspect",
      "--format",
      "{{json .Config.Labels}}",
      options.image,
    ]),
    "image labels",
  );
  const user = runOut("docker", [
    "image",
    "inspect",
    "--format",
    "{{.Config.User}}",
    options.image,
  ]);
  if (user !== "node" && user !== "1000") {
    fail(`add-on image must run as non-root node user (found ${user || "<empty>"})`);
  }
  const expectedLabels = {
    "org.opencontainers.image.title": "Chartheart PineTS add-on (AGPL-3.0-only)",
    "org.opencontainers.image.version": options.expectedVersion,
    "org.opencontainers.image.licenses": "AGPL-3.0-only",
  };
  for (const [name, expected] of Object.entries(expectedLabels)) {
    if (labels?.[name] !== expected) {
      fail(`image label ${name} mismatch: expected ${expected}, got ${String(labels?.[name])}`);
    }
  }
  if (
    typeof labels?.["org.opencontainers.image.source"] !== "string" ||
    !labels["org.opencontainers.image.source"].includes("github.com") ||
    typeof labels?.["org.opencontainers.image.description"] !== "string"
  ) {
    fail("add-on image is missing OCI source/description labels");
  }

  const containerName = `chartheart-pinets-verify-${randomBytes(4).toString("hex")}`;
  const port = options.port;
  const baseUrl = `http://127.0.0.1:${String(port)}`;
  try {
    runOut("docker", [
      "run",
      "-d",
      "--name",
      containerName,
      "-p",
      `127.0.0.1:${String(port)}:8090`,
      "--memory",
      "768m",
      "--memory-swap",
      "768m",
      "--cpus",
      "1",
      options.image,
    ]);
    const containerId = runOut("docker", ["inspect", "--format", "{{.Id}}", containerName]);
    const memory = Number(
      runOut("docker", ["inspect", "--format", "{{.HostConfig.Memory}}", containerName]),
    );
    const nanoCpus = Number(
      runOut("docker", ["inspect", "--format", "{{.HostConfig.NanoCpus}}", containerName]),
    );
    if (memory !== 768 * 1024 * 1024) {
      fail(`add-on container memory cap mismatch: got ${String(memory)}`);
    }
    if (nanoCpus !== 1_000_000_000) {
      fail(`add-on container CPU cap mismatch: got ${String(nanoCpus)}`);
    }
    const env = parseJson(
      runOut("docker", ["inspect", "--format", "{{json .Config.Env}}", containerName]),
      "container environment",
    );
    const mounts = parseJson(
      runOut("docker", ["inspect", "--format", "{{json .Mounts}}", containerName]),
      "container mounts",
    );
    if (!Array.isArray(env)) {
      fail("add-on container environment is missing");
    }
    for (const entry of env) {
      if (
        typeof entry === "string" &&
        /^(DATABASE_URL|CHARTHEART_VAULT_KEY_FILE|CHARTHEART_VAULT_KEYRING_FILE|CHARTHEART_SETUP_TOKEN|OPENAI_API_KEY|ALPACA_API_KEY)=/.test(
          entry,
        )
      ) {
        fail(`add-on container must not receive core secret environment ${entry.split("=")[0]}`);
      }
    }
    if (Array.isArray(mounts) && mounts.length > 0) {
      fail("add-on container must not mount host paths or Docker secrets");
    }

    let health = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetchText(`${baseUrl}/health`);
        if (response.status === 200) {
          health = parseJson(response.body, "add-on health");
          break;
        }
      } catch {
        // Retry while the container starts.
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (health === null) {
      fail("add-on /health did not become ready");
    }
    if (
      health.status !== "ok" ||
      health.service !== "pinets-preview" ||
      health.addon !== "pinets" ||
      health.version !== options.expectedVersion ||
      health.license !== "AGPL-3.0-only" ||
      health.engine !== "PineWorkerEngine" ||
      health.workerMode !== "self-hosted" ||
      health.previewOnly !== true ||
      typeof health.sourceUrl !== "string" ||
      !health.sourceUrl.includes("/addons/pinets")
    ) {
      fail(`add-on /health metadata mismatch: ${JSON.stringify(health)}`);
    }

    const index = await fetchText(`${baseUrl}/index.html`);
    if (index.status !== 200 || !index.body.includes('data-testid="pinets-preview-shell"')) {
      fail("add-on preview index did not serve the expected HTML shell");
    }
    const csp = String(index.headers.get("content-security-policy") ?? "");
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "connect-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'self'",
    ]) {
      if (!csp.includes(directive)) {
        fail(`add-on CSP is missing ${directive}`);
      }
    }
    if (csp.includes("unsafe-eval")) {
      fail("add-on preview document CSP must not allow unsafe-eval");
    }
    const license = await fetchText(`${baseUrl}/LICENSE`);
    if (license.status !== 200 || !license.body.includes("GNU AFFERO GENERAL PUBLIC LICENSE")) {
      fail("add-on image did not serve the AGPL LICENSE");
    }
    const notice = await fetchText(`${baseUrl}/NOTICE`);
    if (
      notice.status !== 200 ||
      !notice.body.includes("AGPL-3.0-only") ||
      !notice.body.includes("LuxAlgo") ||
      !notice.body.includes("ATTRIBUTION REQUIREMENT") ||
      !notice.body.includes("https://github.com/Broda24/chartheart")
    ) {
      fail("add-on image did not serve the NOTICE with AGPL/LuxAlgo/source markers");
    }
    const source = await fetchText(`${baseUrl}/SOURCE`);
    if (source.status !== 200 || !source.body.includes("/addons/pinets")) {
      fail("add-on image did not serve the SOURCE notice");
    }
    const worker = await fetchText(`${baseUrl}/pine-worker.js`);
    if (
      worker.status !== 200 ||
      !worker.body.includes('"prepare"') ||
      !worker.body.includes('"execute"') ||
      !worker.body.includes("postMessage")
    ) {
      fail("add-on image did not serve the self-hosted Pine worker asset");
    }
    const workerCsp = String(worker.headers.get("content-security-policy") ?? "");
    for (const directive of [
      "default-src 'none'",
      "script-src 'self' 'unsafe-eval'",
      "connect-src 'none'",
      "worker-src 'none'",
    ]) {
      if (!workerCsp.includes(directive)) {
        fail(`add-on worker CSP is missing ${directive}`);
      }
    }
    const metadata = await fetchText(`${baseUrl}/package.json`);
    if (metadata.status !== 404) {
      fail(`add-on image exposed package.json (HTTP ${String(metadata.status)})`);
    }
    const lockMetadata = await fetchText(`${baseUrl}/package-lock.json`);
    if (lockMetadata.status !== 404) {
      fail(
        `add-on image exposed package-lock.json (HTTP ${String(lockMetadata.status)})`,
      );
    }
    const traversal = await fetchText(`${baseUrl}/%2e%2e/package.json`);
    if (traversal.status !== 400 && traversal.status !== 404) {
      fail(`add-on image did not reject traversal (HTTP ${String(traversal.status)})`);
    }
    const post = await fetchText(`${baseUrl}/`, { method: "POST", body: "{}" });
    if (post.status !== 405) {
      fail(`add-on image accepted POST (HTTP ${String(post.status)})`);
    }

    const sandboxSuffix = randomBytes(4).toString("hex");
    const sandboxName = `chartheart-pinets-sandbox-verify-${sandboxSuffix}`;
    const sandboxVolume = `chartheart-pinets-sandbox-spool-${sandboxSuffix}`;
    try {
      runOut("docker", [
        "run",
        "-d",
        "--name",
        sandboxName,
        "--network",
        "none",
        "--read-only",
        "--mount",
        `type=volume,source=${sandboxVolume},target=/spool`,
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=16m",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--security-opt",
        `seccomp=${seccompProfilePath}`,
        "--pids-limit",
        "64",
        "--memory",
        "768m",
        "--memory-swap",
        "768m",
        "--cpus",
        "1",
        "--user",
        "1000:1000",
        options.image,
        "node",
        "sandbox.mjs",
      ]);
      const networkMode = runOut("docker", [
        "inspect",
        "--format",
        "{{.HostConfig.NetworkMode}}",
        sandboxName,
      ]);
      if (networkMode !== "none") {
        fail(`sandbox container network mode mismatch: got ${networkMode}`);
      }
      const readonlyRootfs = runOut("docker", [
        "inspect",
        "--format",
        "{{.HostConfig.ReadonlyRootfs}}",
        sandboxName,
      ]);
      if (readonlyRootfs !== "true") {
        fail("sandbox container root filesystem is not read-only");
      }
      const capDrop = parseJson(
        runOut("docker", [
          "inspect",
          "--format",
          "{{json .HostConfig.CapDrop}}",
          sandboxName,
        ]),
        "sandbox cap drop",
      );
      if (!Array.isArray(capDrop) || !capDrop.includes("ALL")) {
        fail("sandbox container does not drop ALL capabilities");
      }
      const pidsLimit = Number(
        runOut("docker", [
          "inspect",
          "--format",
          "{{.HostConfig.PidsLimit}}",
          sandboxName,
        ]),
      );
      if (pidsLimit <= 0 || pidsLimit > 64) {
        fail(`sandbox pids limit mismatch: got ${String(pidsLimit)}`);
      }
      const sandboxMemory = Number(
        runOut("docker", [
          "inspect",
          "--format",
          "{{.HostConfig.Memory}}",
          sandboxName,
        ]),
      );
      const sandboxNanoCpus = Number(
        runOut("docker", [
          "inspect",
          "--format",
          "{{.HostConfig.NanoCpus}}",
          sandboxName,
        ]),
      );
      if (sandboxMemory !== 768 * 1024 * 1024 || sandboxNanoCpus !== 1_000_000_000) {
        fail(
          `sandbox resource limits mismatch: memory=${String(sandboxMemory)} nanoCpus=${String(sandboxNanoCpus)}`,
        );
      }
      const securityOpt = parseJson(
        runOut("docker", [
          "inspect",
          "--format",
          "{{json .HostConfig.SecurityOpt}}",
          sandboxName,
        ]),
        "sandbox security options",
      );
      if (
        !Array.isArray(securityOpt) ||
        !securityOpt.some((entry) => typeof entry === "string" && entry.includes("no-new-privileges")) ||
        !securityOpt.some((entry) => typeof entry === "string" && entry.includes("seccomp"))
      ) {
        fail("sandbox container is missing no-new-privileges or seccomp security options");
      }
      const sandboxEnv = parseJson(
        runOut("docker", ["inspect", "--format", "{{json .Config.Env}}", sandboxName]),
        "sandbox environment",
      );
      if (
        !Array.isArray(sandboxEnv) ||
        sandboxEnv.some(
          (entry) =>
            typeof entry === "string" &&
            /^(DATABASE_URL|CHARTHEART_VAULT_KEY_FILE|CHARTHEART_VAULT_KEYRING_FILE|CHARTHEART_SETUP_TOKEN|OPENAI_API_KEY|ALPACA_API_KEY|CHARTHEART_PINETS_ADDON_URL)=/.test(
              entry,
            ),
        )
      ) {
        fail("sandbox container must not receive core secret environment");
      }
      const sandboxDeadline = Date.now() + 10_000;
      let sandboxLogs = "";
      while (Date.now() < sandboxDeadline) {
        sandboxLogs = runOut("docker", ["logs", sandboxName]);
        if (sandboxLogs.includes("sandbox.ready")) {
          break;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
      }
      if (!sandboxLogs.includes("sandbox.ready")) {
        fail(`sandbox container did not report ready: ${sandboxLogs.slice(0, 300)}`);
      }
    } finally {
      spawnSync("docker", ["rm", "-fv", sandboxName], {
        encoding: "utf8",
        timeout: 30_000,
      });
      spawnSync("docker", ["volume", "rm", "-f", sandboxVolume], {
        encoding: "utf8",
        timeout: 30_000,
      });
    }
    process.stdout.write(
      `pinets-image: PASS (${options.image}; user=${user}; container=${containerId.slice(0, 12)}; version=${options.expectedVersion}; license=AGPL-3.0-only; preview memory=768m cpus=1; sandbox network=none read-only cap-drop=ALL seccomp/no-new-privileges pids=64 memory=768m cpus=1; /health preview, LICENSE, NOTICE, SOURCE, self-hosted worker, CSP and guards verified)\n`,
    );
  } finally {
    spawnSync("docker", ["rm", "-f", containerName], {
      encoding: "utf8",
      timeout: 30_000,
    });
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `pinets-image: FAIL: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
