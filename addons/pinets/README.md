# Chartheart PineTS add-on (AGPL-3.0-only, optional)

Separately built, optional preview add-on for Chartheart. It runs
`@luxalgo/vela-pinets` (`PineWorkerEngine`) and `pinets` inside a self-hosted
Web Worker and renders a preview chart from Chartheart's validated chart data
adapter (`GET /api/market/chart/bars`). It is **preview-only**: no server
backtests, no Quant tools, no secrets and no direct provider calls.

- **License:** AGPL-3.0-only (`LICENSE`), with upstream notices in `NOTICE`,
  `VELA-LICENSE` and `VELA-NOTICE`. Corresponding source:
  `https://github.com/Broda24/chartheart/tree/v0.3.0/addons/pinets`.
- **Separate boundary:** this directory is outside the pnpm workspace and is
  not referenced by the core root manifests, `pnpm-lock.yaml`, the core image
  or the default Compose stack. It has its own `package-lock.json`, Dockerfile,
  image (`chartheart-pinets`) and SBOM.
- **Opt-in:** the add-on is disabled by default. Operators enable the
  `pinets` Compose profile and set `CHARTHEART_PINETS_ADDON_URL=http://pinets-worker:8090`
  on the core `app` service; the Charts workspace exposes an explicit opt-in
  control after that.
- **Pinned versions:** `@luxalgo/vela` 0.11.7 (same as core),
  `@luxalgo/vela-ui` 0.4.7, `@luxalgo/vela-pinets` 0.3.8, `pinets` 0.13.2.
  The Vela/Pine group is updated together by Dependabot.
- **Worker/CSP:** `PineWorkerEngine` is created with a self-hosted `workerUrl`
  (`/pinets-addon/pine-worker.js`), emitted from the pinned package at build
  time. The core proxy serves the preview under `worker-src 'self'` (no
  `blob:` worker needed). Dedicated same-origin workers use their own response
  CSP (`default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src
  'none'; worker-src 'none'`) because PineTS evaluates transpiled scripts
  inside the worker; the preview document itself stays on `script-src 'self'`
  without `'unsafe-eval'`, and the worker has no network/DOM/secret access.
  The Vite build strips the package's unused inline Blob worker literal from
  the main bundle.
- **Untrusted scripts:** sample Pine v6 indicator and strategy scripts run on
  mount; the custom script editor caps input length, applies execution
  timeouts and surfaces structured errors (`role=alert`) without crashing the
  preview or displaying stacks/secrets. Pine scripts execute in the worker
  with no access to cookies, settings or the Secret Vault; the add-on container
  has no database credentials and no vault secret.

## Local build and checks

```bash
cd addons/pinets
npm ci
npm run typecheck
npm test          # build, worker emission, bundle budgets, license/marker checks
node server.mjs   # http://127.0.0.1:8090/health
```

`npm test` prints `addon-check: PASS` and the measured gzip sizes. The Pine
worker chunk budget is 600,000 B gzip; the main add-on preview bundle budget is
1,100,000 B gzip (it contains the separate Vela workspace copy and Pine engine
code, never the core chart chunk).

## Image

```bash
docker build -t chartheart-pinets:local addons/pinets
docker run --rm -p 127.0.0.1:8090:8090 --memory 768m --cpus 1 chartheart-pinets:local
curl --fail http://127.0.0.1:8090/health
```

The image runs as the non-root `node` user, listens on port 8090 inside the
internal `core` network, exposes `/health`, `/LICENSE`, `/NOTICE`, `/SOURCE`
and the built preview assets. The core app proxies the preview under
`/pinets-addon/*` after Admin-session authentication, strips cookies/auth
headers toward the add-on container, and applies a strict CSP
(`worker-src 'self'`, `connect-src 'self'`, `frame-ancestors 'self'`).
