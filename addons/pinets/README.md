# Chartheart PineTS add-on (AGPL-3.0-only, optional)

Separately built, optional PineTS add-on for Chartheart. It provides two
services from the same AGPL-3.0-only image, both disabled by default under the
Compose profile `pinets`:

- **`pinets-preview`** (`node server.mjs`): serves the opt-in browser preview
  (`@luxalgo/vela-pinets` `PineWorkerEngine` + `pinets` in a self-hosted Web
  Worker) and renders a preview chart from Chartheart’s validated chart data
  adapter (`GET /api/market/chart/bars`). It is **preview-only**: no server
  backtests, no Quant tools, no secrets and no direct provider calls.
- **`pinets-worker`** (`node sandbox.mjs`): the isolated server-side backtest
  sandbox. Approved backtests from the core worker arrive as bounded JSON files
  on the shared `backtest_spool` volume; the sandbox has `network_mode: none`,
  no secrets or DB credentials, a non-root user, read-only root filesystem +
  `/tmp` tmpfs, `cap_drop: ALL`, `no-new-privileges`, an explicit seccomp
  profile, PID/memory/CPU limits and a 60 s wall timeout. It processes one
  request at a time in a killable child process, validates plan/snapshot/request
  hashes, enforces the 5,000-bar and 9,000-trade bounds, supports cancel
  markers and writes atomic bounded `BacktestResult` files back to the spool.
  Core worker code never imports or evaluates generated Pine scripts.

- **License:** AGPL-3.0-only (`LICENSE`), with upstream notices in `NOTICE`,
  `VELA-LICENSE` and `VELA-NOTICE`. Corresponding source:
  `https://github.com/Broda24/chartheart/tree/v0.4.0/addons/pinets`.
- **Separate boundary:** this directory is outside the pnpm workspace and is
  not referenced by the core root manifests, `pnpm-lock.yaml`, the core image
  or the default Compose stack. It has its own `package-lock.json`, Dockerfile,
  image (`chartheart-pinets`) and SBOM.
- **Opt-in:** the add-on is disabled by default. Operators enable the
  `pinets` Compose profile and set
  `CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090` on the core `app`
  service; the Charts workspace exposes an explicit opt-in control after that.
  The backtest sandbox uses the shared spool volume, never HTTP.
- **Pinned versions:** `@luxalgo/vela` 0.11.7 (same as core),
  `@luxalgo/vela-ui` 0.4.7, `@luxalgo/vela-pinets` 0.3.8, `pinets` 0.13.2.
  The Vela/Pine group is updated together by Dependabot.
- **Backtest engine contract (pinned `pinets` 0.13.2):** single-symbol OHLCV
  only, `strategy()` Pine v6 scripts only (no imports or multi-symbol
  `request.*`), maximum 5,000 bars, 9,000 closed-trade ledger window with
  explicit truncation flag/warning, script `calc_bars_count` ignored, approved
  initial capital / commission percent / slippage ticks override declaration
  values, and explicit assumptions plus parity note (“simulation, not a
  TradingView parity guarantee, not investment advice”). The result exposes
  the `pinets` engine version/runtime/contract metadata, snapshot ID/hash,
  metrics, per-bar equity curve and bounded trade ledger.
- **Worker/CSP:** `PineWorkerEngine` is created with a self-hosted `workerUrl`
  (`/pinets-addon/pine-worker.js`), emitted from the pinned package at build
  time. The core proxy serves the preview under `worker-src 'self'` (no
  `blob:` worker needed). Dedicated same-origin workers use their own response
  CSP (`default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src
  'none'; worker-src 'none'`) because PineTS evaluates transpiled scripts
  inside the worker; the preview document itself stays on `script-src 'self'`
  without `'unsafe-eval'`, and the worker has no network/DOM/secret access.
- **Untrusted scripts:** sample Pine v6 indicator and strategy scripts run on
  mount; the custom script editor caps input length, applies execution
  timeouts and surfaces structured errors (`role=alert`) without crashing the
  preview or displaying stacks/secrets. Server backtest scripts run only in
  the isolated sandbox after an explicit one-time Admin approval bound to the
  plan hash.

## Local build and checks

```bash
cd addons/pinets
npm ci
npm run typecheck
npm test          # build, worker emission, bundle budgets, license/marker checks + backtest golden/sandbox tests
node server.mjs   # preview: http://127.0.0.1:8090/health
SPOOL_DIR=/tmp/chartheart-spool node sandbox.mjs  # local spool sandbox
```

`npm test` prints `addon-check: PASS` and the measured gzip sizes, then runs
`node --test test/backtest.test.mjs`: deterministic golden EMA cross backtest
(exact metrics/trades/equity/snapshot hash), request/bar/trade-cap validation,
and spool sandbox success/timeout/cancel/invalid-request behavior. The Pine
worker chunk budget is 600,000 B gzip; the main add-on preview bundle budget is
1,100,000 B gzip.

## Image

```bash
docker build -t chartheart-pinets:local addons/pinets
docker run --rm -p 127.0.0.1:8090:8090 --memory 768m --cpus 1 chartheart-pinets:local
curl --fail http://127.0.0.1:8090/health
```

The image runs as the non-root `node` user and defaults to the preview server.
The Compose profile overrides the `pinets-worker` service command with
`node sandbox.mjs` and hardened runtime settings (see `compose.yaml`,
`deploy/pinets-seccomp.json`). `/health` reports `service: "pinets-preview"`,
LICENSE/NOTICE/SOURCE and preview metadata. The core app proxies the preview
under `/pinets-addon/*` after Admin-session authentication, strips cookies/auth
headers toward the add-on container, and applies a strict CSP.
