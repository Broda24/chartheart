# Release gates and milestone exit checklists

All five gate categories are blocking for milestone releases. Local/CI gates
run in `pnpm verify` and the CI workflow on every pull request and push to
`main`/`integration`; the tag-only release workflow re-runs verification and
adds image publication, signing, SBOM and clean-install verification before a
GitHub Release is created.

## M2 Chart Workspace (v0.3.0) — tickets 34–39 (core + optional Pine add-on)

Tickets 34–37 land the lazy-loaded Vela single-chart workspace, own
paginating Coinbase and Alpaca BYOK US equities/ETFs chart bridge, live chart
SSE stream, cross-market symbol search and timeframe/range/market switching,
built-in indicator picker/settings, drawing tools/object tree, Watchlist/Data
Window/News panels and per-Operator Postgres workspace persistence. Ticket 38
adds the 2×2 grid, shared feed/SSE cache, named saved layouts, workspace
schema v2 with v1 migration, performance gates and the live-update soak.
Ticket 39 completes the optional AGPL-3.0-only PineTS add-on (`pinets-worker`
image/profile, opt-in browser `PineWorkerEngine` preview, strict
license/SBOM separation and the v0.3.0 release gate).

**M2 integration status (2026-12-25): all five gate categories pass in
integration CI run `51864554725` (commit `be0507b`).** All eight CI jobs
(`typecheck`, `lint`, `test` with real Postgres, `build`, `secret-scan`,
`compose-smoke`, `pinets-addon`, `e2e`) are green: 74 test files / 508 tests
passed; 39 Playwright E2E passed including both `charts-pinets.spec.ts` tests;
core bundle shell 97,833 B / lazy Chart 538,265 B gzip; add-on preview
715,457 B / worker 273,089 B gzip; warm-cache Market Pulse 159 ms, Chart
single 893 ms, 2×2 grid 914 ms, pan/zoom 60.0 fps both layouts; compose soak
PASS `updates=20 durationMs=6000 appMemMiB=69.1->69.7 capMiB=768` with the
optional profile disabled by default and core SBOM free of PineTS (326
packages); add-on image verification PASS and add-on SBOM PASS (90 packages,
4 PineTS entries, AGPL-3.0-only).

**M2 exit summary (2026-12-25): all five categories are complete and v0.3.0 is
released.** Tag `v0.3.0` on main commit `1476cf9` (PR #17 merge; main CI run
`51865710613` and CodeQL run `51865710040` green) triggered release workflow
run `51866286273`, which passed `validate-release`, `publish-ghcr-image`,
`verify-release-install` and `publish-github-release`: published core digest
`ghcr.io/broda24/chartheart@sha256:55854c8f38e71880d0010eefd56460adfc2499e07fa132c212258432f59f6790`
with SPDX-2.3 SBOM `chartheart-0.3.0.spdx.json` (326 packages, 904,505 bytes,
no PineTS) and optional AGPL-3.0-only add-on digest
`ghcr.io/broda24/chartheart-pinets@sha256:8e45e551d3406be21ba1cb87df9c5a062adad5287eb17aaf185252d179a2a8b2`
with separate SPDX-2.3 SBOM `chartheart-pinets-0.3.0.spdx.json` (90 packages,
4 PineTS entries, 62,553 bytes); both digests keyless Cosign signed/verified,
both public GHCR packages anonymously pulled, clean-host
`verify-release-install` (core-only, add-on disabled by default, Pine-free)
and `verify-pinets-image` PASS, and GitHub Release
[v0.3.0](https://github.com/Broda24/chartheart/releases/tag/v0.3.0) published
with both SBOM assets. Details in
[`docs/releases/v0.3.0.md`](../releases/v0.3.0.md).

- [x] **Lazy route + budgets**: the Charts route dynamically imports
  `ChartsWorkspace` (Vela core + adapter); `e2e/charts.spec.ts` verifies the
  `ChartsWorkspace-*.js` chunk is not requested on Market Pulse and is loaded
  after navigating to Charts. `pnpm bundle-budget` enforces shell + Market
  Pulse ≤300,000 B gzip and lazy Chart route ≤650,000 B gzip and rejects any
  Chart chunk referenced by `index.html`. Ticket 38 local `pnpm bundle-budget`
  measurement: **97,834 B** shell (`apps/web/dist/assets/index-*.js`) and
  **537,030 B** lazy Chart route (`ChartsWorkspace-*.js`, Vela 0.11.7 +
  adapter), both within budget. Final v0.3.0 local measurement including the
  opt-in Pine add-on panel: **97,833 B** shell and **538,265 B** lazy Chart
  route, both within budget.
- [x] **Validated provider bridge**: `GET /api/market/chart/bars?symbol=...&timeframe=...&range=...`
  (Admin session, no-store) serves own paginated Coinbase Exchange candles
  (bounded 300-row `start`/`end` windows, advancing by earliest returned
  timestamp, fixing the 299-bar stop), validated canonical bars with strict
  OHLC/alignment/ordering/dedup checks and snapshot identity, `1M`/`3M` deep
  history >300 bars, direct `5m/15m/1h/6h/1d` plus deterministically aggregated
  `2h/4h/12h` labelled with source timeframe/provider granularity, explicit
  `1D/1W/1M/3M` range + bounded 5,000-bar coverage/truncation and explicit
  502/503 provider errors; cached bars after provider failure are labelled
  stale, never live.
- [x] **Live stream**: authenticated `GET /api/market/chart/stream?symbol=...&timeframe=...`
  SSE emits validated `status` (`live`/`stale` with safe error) and `bars`
  events for forming-candle updates and new-bar appends, refreshes the latest
  validated provider bars on a configurable poll interval, and recovers after
  provider failure; the SPA reconnects with backoff, refetches history to
  backfill and labels stale/reconnecting/error states without showing
  unvalidated data.
- [x] **Symbol search + controls**: authenticated `GET /api/market/chart/symbols`
  validates Coinbase `/products`, merges catalog US equities/ETFs with
  venue/source/asset-class/precision/tick-size/delay/supported-timeframe
  metadata and explicit provider gaps, and reports mixed sources/partial
  provider failures; visible host search, timeframe and range controls sync
  `/charts?symbol=...&timeframe=...&range=...` and switch Coinbase/Alpaca
  markets, symbols, timeframes and ranges without full page reloads, while
  unsupported timeframes and unknown symbols show explicit states.
- [x] **Alpaca BYOK equities/ETFs bridge**: Alpaca API key ID and secret are
  read from the Secret Vault server-side only; missing, invalid or vault-locked
  credentials return explicit settings gaps with a Settings link and never
  fake bars. The adapter paginates validated `/v2/stocks/{symbol}/bars`
  responses with `page_token`/limit bounds, serves direct `5m/15m/1h/1d`
  history for catalog US equities/ETFs across `1D/1W/1M/3M` ranges with strict
  symbol/order/dedup/OHLC/precision/snapshot validation, explicit
  `unsupported_timeframe`/feed-entitlement (`iex`/`sip`/`delayed_sip`)
  handling, rate-limit `429` + `Retry-After`, safe malformed-payload `502`
  rejections and stale-labelled cached bars. The authenticated chart SSE
  stream serves Alpaca symbols with forming-candle/new-bar updates and
  missing-credential stale gaps; legend/footer/DOM markers show Alpaca venue,
  IEX/SIP source label, precision/tick size, delay tier and freshness.
- [x] **Alpaca contract and E2E coverage**: `alpaca-chart.test.ts` covers
  deterministic paginated bars/quotes, invalid payloads, duplicates/ordering/
  OHLC/precision rejection, tier limits, feed gaps, rate limits, unsupported
  timeframes, stale/recovery, server-side-only credentials and no secret
  leakage; fixture server supports deep Alpaca bars, live tick/append and
  `alpacaMode` error controls; `e2e/charts-alpaca.spec.ts` verifies missing/
  invalid key Settings gaps, Settings UI credential save/replace, AAPL/SPY
  fixture values/precision/venue/delay/freshness, cross-market search
  switching without reload, live AAPL updates, rate-limit/stale/recovery,
  malformed/unauthorized/unsupported states and no key leakage in network,
  DOM or container logs; compose-smoke and release verification check Alpaca
  chart history/search/stream/gaps without live network.
- [x] **Vela workspace + states**: the single-chart Vela workspace renders
  default BTC-USD 1h 1M candles (Watchlist and Top Movers links pass
  `?symbol=`), accessible DOM legend/status (symbol, timeframe, aggregation,
  range/coverage, venue, source, freshness, delay, price, OHLC, bar count,
  timestamp), and loading/provider-error/empty/unsupported-symbol states that
  preserve the workspace controls and name the missing dependency.
- [x] **Theme, attribution and license**: `ws.setTheme` follows host
  dark/light tokens (`#131722` / `#ffffff`, accent `#2962ff`, up/down tokens),
  the Vela attribution mark stays visible plus host “Vela™”/Apache-2.0/notices
  links, and `THIRD-PARTY-NOTICES.md`, `licenses/vela/{LICENSE,NOTICE}`,
  `/third-party-notices.txt`, `/vela-LICENSE.txt` and `/vela-NOTICE.txt` ship
  in the image and web dist (`pnpm license-boundary` enforces).
- [x] **Contract/E2E coverage**: `chart-history.test.ts`, `chart-stream.test.ts`,
  `coinbase-fixture-server.test.ts`, `chart-workspace.test.tsx`,
  `packages/shared/test/chart.test.ts` and `e2e/charts.spec.ts` cover deep
  pagination/299 regression, aggregation/dedup/corrupt payload rejection,
  search/errors, live tick/append without reload, symbol/timeframe/range
  switching, stale/reconnect backfill and zero console errors in normal flows.
- [x] **Indicators + drawings + object tree**: the host indicator picker adds,
  configures (native Vela input schemas), hides and removes 14 curated built-in
  Vela native studies (`sma`, `ema`, `moving-average`, `bollinger-bands`,
  `vwap`, `rsi`, `macd`, `stochastic`, `average-true-range`, `momentum`,
  `williams-percent-r`, `supertrend`, `keltner-channels`, `donchian-channels`);
  values and study panes come from Vela's data-window readout/inspect state and
  are validated against deterministic fixture mathematics. Host drawing tools
  arm Vela's native drawing engine for trend line, horizontal line, rectangle,
  Fibonacci retracement, text and ruler plus magnet/stay modes, undo/redo,
  object tree selection/edit/visibility/lock/delete/clear, per-symbol drawing
  documents and native Vela attribution (the host replaces only Vela chrome
  around the unchanged chart engine).
- [x] **Watchlist, Data Window, News panels**: responsive host side panels
  around the active chart list persisted Postgres Watchlist symbols with
  price/change/source/gaps and switch symbols in place without reload, show
  validated OHLCV + Vela indicator values (latest/hovered bar, source,
  precision, freshness), and render the official `/api/news/calendar` snapshot
  as plain Untrusted Content with official links, timestamps, BLS/BEA
  placeholders and gaps; no alerts engine is added.
- [x] **Per-Operator Postgres workspace persistence**: expand/contract
  migrations `0010_expand_chart_workspace` / `0011_contract_chart_workspace`
  add `chart_workspaces` keyed by the Admin email with schema version and
  JSONB state; strict Zod state/response schemas version indicators, drawings,
  layout/panel, tool modes, watchlist context and (schema v2, ticket 38) the
  single/2×2 layout, active cell and four cell selections/indicator ledgers
  (bounded drawings/anchors/inputs/symbols). Authenticated
  `GET/PUT /api/market/chart/workspace` (`no-store`,
  Origin/`Sec-Fetch-Site`/CSRF, 256 KB body limit, audit event
  `chart.workspace.saved` without state/secrets) saves debounced changes and
  reloads layouts, indicators, drawings and panels; valid v1 state migrates to
  v2 on read/save; corrupted JSON, invalid state or unknown future schema
  versions return an explicit safe fallback without crashing or overwriting
  the invalid row until the next edit, and the UI surfaces the recovery
  notice. Named saved layouts use `chart_layouts` (`0012`/`0013`) and audited
  `GET/PUT/DELETE /api/market/chart/layouts`.
- [x] **Workspace tests/E2E/docs**: shared schema tests
  (`packages/shared/test/chart-workspace.test.ts`), DB store/migration unit +
  Postgres integration tests (`packages/db/test/chart-workspace*.test.ts`),
  server route/CSRF/audit/corruption tests
  (`apps/server/test/chart-workspace-*.test.ts`), web parser/component tests
  (`apps/web/test/chart-workspace-panels.test.tsx`) and Playwright
  `e2e/charts-workspace.spec.ts` cover fixture-validated indicator values and
  panes, draw/edit/undo/redo/hide/lock/delete/clear, Watchlist symbol switch,
  Data Window, News, reload persistence, corrupted/unsupported state fallback,
  keyboard/focus/ARIA states, themes/viewports and zero console errors.
  `compose-smoke` and `verify-release-install` verify the workspace endpoint
  round-trip; release notes/README document the new migrations and budget.
- [x] **2×2 multi-chart grid and shared feed (ticket 38)**: the layout bar
  switches single chart ↔ 2×2 grid; each of four cells keeps its own
  symbol/timeframe/range, indicator ledger, drawings and legend with
  source/venue/freshness/delay labels; toolbar/panels act on the active cell;
  per-cell search and Watchlist switching update the active cell and URL
  without reload; cell failures are isolated. `ChartFeedHub` coalesces history
  requests by symbol/timeframe/range and shares one validated SSE stream per
  symbol/timeframe (verified in `chart-feed-hub.test.ts` and
  `e2e/charts-grid.spec.ts` duplicate BTC-USD 1h cells: one history request
  and one stream).
- [x] **Saved layouts, schema v2 and safe fallback**: strict versioned Zod
  workspace schema v2 stores layout, active cell, four cells and indicator
  ledgers (with top-level active-cell mirrors); valid v1 documents migrate on
  read/save and corrupt/unknown versions fall back with the existing notice.
  Named saved layouts persist in `chart_layouts` via
  `0012_expand_chart_layouts` / `0013_contract_chart_layouts` and
  authenticated Origin/CSRF-protected `GET/PUT/DELETE /api/market/chart/layouts`
  with `chart.layout.saved`/`chart.layout.deleted` audits; corrupt stored
  layout rows are skipped (`invalidCount`) with a visible warning and never
  overwritten. UI save/load/delete, reload persistence and corrupt-layout
  fallback are covered by `e2e/charts-grid.spec.ts`, server/DB/shared tests
  and compose-smoke/release-install round-trips.
- [x] **Performance and soak gates**: `e2e/performance.spec.ts` measures
  warm-cache Chart route first interactive median ≤3.0 s (single and 2×2 grid)
  and samples `requestAnimationFrame` frame timestamps during mouse pan/wheel
  on both layouts for the ≥55 fps gate, annotating actual samples/frame count/
  p95 frame time. Bundle budgets remain shell ≤300 kB and lazy Chart route
  ≤650 kB gzip (measured in local verification below). `compose-smoke.mjs`
  runs a bounded live SSE soak (default 6 s, configurable via
  `CHARTHEART_SMOKE_SOAK_SECONDS`) asserting `OOMKilled=false`,
  `RestartCount=0`, app memory <95% of the 768 MB cap and growth ≤128 MiB,
  printing measured `appMemMiB=before->after` and update count under the
  enforced 2 vCPU / 4 GB stack caps.
- [x] **Grid/saved-layout E2E and docs**: `e2e/charts-grid.spec.ts` covers
  layout switch, per-cell symbol/timeframe/range/indicator updates, live tick
  updates across shared cells, watchlist switching from a grid cell, saved
  layout save/load/delete + reload persistence, corrupt saved layout fallback,
  attribution presence in multi-chart view, dark/light themes at 1366×768 and
  1920×1080, keyboard layout switching/focus and zero console/external network
  errors. README, deploy README and release-gates document routes, migrations,
  budgets, soak output and fallback semantics.
- [x] **Optional AGPL PineTS add-on boundary (ticket 39)**: `addons/pinets` is
  a standalone AGPL-3.0-only package outside the pnpm workspace with its own
  npm `package-lock.json`, `LICENSE` (AGPL-3.0-only), `NOTICE`/Vela notices,
  Vite build, self-hosted worker emission, Dockerfile and checks
  (`npm ci && npm run typecheck && npm test`). Pinned versions:
  `@luxalgo/vela` 0.11.7 (matching core), `@luxalgo/vela-ui` 0.4.7,
  `@luxalgo/vela-pinets` 0.3.8, `pinets` 0.13.2. The core manifests,
  `pnpm-lock.yaml`, `.dockerignore`/`deploy/Dockerfile`, core image and core
  SBOM contain no `pinets`, `@luxalgo/vela-pinets` or `@vela-pinets`;
  `scripts/check-license-boundary.mjs` validates both sides of the boundary;
  `scripts/generate-pinets-sbom.mjs` generates the add-on SPDX SBOM from its
  pinned lockfile and `scripts/check-sbom-boundary.mjs` validates core (no
  PineTS) and add-on (AGPL/PineTS) SPDX SBOMs. Measured add-on budgets: main preview bundle
  ≤1,100,000 B gzip and self-hosted `pine-worker.js` Pine chunk ≤600,000 B
  gzip (measured add-on preview `715,457 B` gzip; worker `273,089 B` gzip;
  separate from the core chart chunk); the worker is loaded via `workerUrl` under
  `worker-src 'self'` (no `blob:` worker), and the Vite build strips the
  unused inline Blob worker literal from the main bundle.
- [x] **Optional `pinets-worker` image and profile (ticket 39)**:
  `compose.yaml` builds `chartheart-pinets:local` from `addons/pinets` under
  profile `pinets` and `compose.release.yaml` uses
  `${CHARTHEART_PINETS_IMAGE:-ghcr.io/broda24/chartheart-pinets:0.3.0}` with
  no build section; the service is disabled by default, internal `core`
  network only, no host ports, no vault/DB secrets, `mem_limit`/`memswap_limit`
  768m, `cpus: 1.0`, `/health` check and stop grace. Optional caps add 768 MB
  to the 2,048 MB core total = **2,816 MB (2.75 GB)** inside the 2 vCPU / 4 GB
  budget. `scripts/verify-pinets-image.mjs` verifies the built/published image
  (OCI AGPL labels, non-root user, caps, `/health`, `/LICENSE`, `/NOTICE`,
  `/SOURCE`, self-hosted worker, CSP, static/traversal/method guards, no core
  secrets); CI `pinets-addon` builds/starts it, verifies it and generates
  `chartheart-pinets-0.3.0.spdx.json` (artifact `release-sbom-pinets`).
- [x] **Core add-on status/proxy and security (ticket 39)**:
  `CHARTHEART_PINETS_ADDON_URL` is empty/disabled by default (validated
  http/https URL, no credentials/query/fragment). Authenticated no-store
  `GET /api/market/chart/pinets/status` returns disabled by default or enabled
  with preview/worker URL, source URL, version `0.3.0`, `AGPL-3.0-only` and
  preview-only metadata. The authenticated restricted `/pinets-addon/*` proxy
  allows only safe GET static paths (blocks traversal/encoded paths, internal
  `package.json`/`server.mjs`/`scripts`/`src`, redirects and other methods),
  forwards only minimal headers (no cookies/auth/CSRF/forwarded headers),
  strips upstream cookies/internal headers, enforces upstream timeout and
  response-size limits, and sets strict headers/CSP (`default-src 'none'`,
  `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src
  'self'`, `worker-src 'self'`, `frame-ancestors 'self'`, `base-uri 'none'`,
  `form-action 'none'`, `object-src 'none'`, `x-frame-options: SAMEORIGIN`,
  `cache-control: no-store`). The self-hosted `pine-worker.js` response gets
  its own worker-only CSP (`default-src 'none'; script-src 'self'
  'unsafe-eval'; connect-src 'none'; worker-src 'none'`) because PineTS
  evaluates transpiled scripts inside the dedicated worker; the preview
  document CSP remains eval-free and the worker has no network/DOM/secret
  access (dedicated workers use response CSP, not the owner document policy).
  `apps/server/test/pinets-routes.test.ts` covers
  auth, disabled default, enabled metadata, header stripping, traversal,
  timeout, oversized response, unreachable upstream and log secrecy; config
  tests cover URL validation.
- [x] **Browser Pine preview and opt-in UI (ticket 39)**: the Charts workspace
  renders a clearly labelled `PineTS preview · AGPL-3.0-only · opt-in` panel
  that stays hidden/iframe-free until the Operator opts in and the add-on is
  configured; it shows source/NOTICE/licence links, preview-only notice and
  coherent active-cell symbol/timeframe/range/theme context. The add-on
  preview (`addons/pinets`) uses its own separate Vela instance +
  `PineWorkerEngine` in a Web Worker, fetches only validated bars from
  `/api/market/chart/bars` (same-origin session), runs sample Pine v6
  indicator `Chartheart EMA 20` (EMA plots + last value diagnostics) and
  strategy `Chartheart EMA Cross` (strategy trade markers from Vela inspect +
  trade ledger, visible diagnostics/labels), and has a custom Pine v6 script
  editor with 16,000-char input cap, execution timeouts, worker restart on
  timeout and sanitised structured errors (`role=alert`, no stack/paths).
  `e2e/charts-pinets.spec.ts` covers enabled/AGPL opt-in state, iframe load,
  sample indicator + strategy marker DOM diagnostics, validated fixture bars
  and last close equality, invalid script clean error + preview still usable,
  CSP/worker attribute checks, network isolation (only chart data/static addon
  requests; no settings/vault/auth/audit/external calls), themes/viewports,
  keyboard opt-in and accessibility/no horizontal overflow. `compose.e2e.yaml`
  keeps the URL empty by default; CI E2E exports
  `CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090` and starts
  `--profile pinets`.
- [x] **Core-only acceptance stays independent + release gate (ticket 39)**:
  `compose-smoke` verifies the default Compose profile contains only
  app/postgres/worker, the core image/package/lock are Pine-free, the add-on
  status is `disabled` and `/pinets-addon/*` is 404/401; `verify-release-install.mjs`
  verifies the same default-disabled state and core image Pine-free in the
  published release; core bundle/lazy-chart/performance/soak/design gates are
  unchanged when the add-on is disabled. Version bump to **0.3.0** across root
  and workspace manifests (`services/pinets-worker`), `addons/pinets/package.json`,
  `deploy/Dockerfile`, `addons/pinets/Dockerfile` and `compose.release.yaml`
  defaults; `node scripts/release-meta.mjs --tag v0.3.0` validates add-on and
  core versions/notes; `docs/releases/v0.3.0.md` records M2 highlights, gates,
  final artifacts/digests/run IDs, upgrade/rollback notes and known limits.
  Release workflow validates add-on tests, publishes immutable
  `ghcr.io/broda24/chartheart-pinets:0.3.0` with OCI AGPL labels, non-existence
  precheck, separate SPDX SBOM `chartheart-pinets-0.3.0.spdx.json`
  (`release-sbom-pinets`, generated by `scripts/generate-pinets-sbom.mjs`
  from the pinned add-on lockfile), keyless Cosign sign/verify and image verification,
  and attaches both SBOMs/digests to the GitHub Release; `compose-smoke`/
  release core SBOM (`chartheart-0.3.0.spdx.json`, `release-sbom-core`)
  validates no PineTS. Dependabot has grouped `vela-pine` entries for `/` and
  `/addons/pinets` so Vela/Pine updates cover both lockfiles together.

## M1 Market Pulse (v0.2.0) exit gates

**M1 exit summary (2026-12-25): all five categories are complete and v0.2.0 is
released.** Integration CI run `51801069392` (final main CI `51802567883` and
PR #15 checks including CodeQL) passed all seven jobs (`typecheck`, `lint`,
`test` against real Postgres, `build`, `secret-scan`, `compose-smoke`, `e2e`
incl. design/performance gates). Tag `v0.2.0` on main commit `ebf0301` (PR #15)
triggered release workflow run `51802854978`, which passed
`validate-release`, `publish-ghcr-image`, `verify-release-install` and
`publish-github-release`: published digest
`sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
SPDX-2.3 SBOM `chartheart-0.2.0.spdx.json` (287 packages), keyless Cosign
signed/verified, anonymous GHCR pull and clean-host verification PASS; GitHub
Release
[v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0) published.
Details in [`docs/releases/v0.2.0.md`](../releases/v0.2.0.md). Historical M0
gates and evidence remain below unchanged.

### Function

- [x] Official news and macro-release calendar: `GET /api/news/calendar`
  (Admin session required, `Cache-Control: no-store`) returns a strict,
  content-addressed snapshot assembled by `assembleNewsCalendarSnapshot` from
  validated official source outcomes. News items carry official Federal
  Reserve RSS titles, allowlisted `https://www.federalreserve.gov` links,
  `publishedAt`, `fetchedAt`, `sourceId` and `sourceLabel`; release entries
  carry source, series, unit, frequency, delay tier, release date, as-of and
  fetched timestamps, details, freshness and raw validated values.
- [x] BLS/BEA key-missing states are explicit placeholders and gaps: BLS
  keyless v1 access renders `keyState: "optional_key_missing"` with the
  optional-key placeholder while keeping validated official values; BEA
  without a UserID renders `status: "key_missing"` source placeholder and a
  `bea_gdp` gap with `rawValue: null`, no date/timestamp and the explicit
  `missing_credentials` message. No invented events, dates or values.
- [x] Safety and validation: official link host allowlist enforced in shared
  Zod schemas, server assembly and browser parser; non-official RSS links are
  rejected/omitted and never rendered; RSS/feed text is displayed as plain
  text with `rel="noopener noreferrer"` and `target="_blank"`; malformed or
  inconsistent payloads fail closed in client parsers; no secrets in
  calendar responses or logs.
- [x] Complete Market Pulse home: responsive desktop assembly of the
  Macro-Regime-Score regime card, live Coinbase BTC-USD quote panel, six
  cross-asset snapshot tiles, persisted Postgres Watchlist, Top Movers and
  official news/release calendar. Works with zero LLM configured; all sections
  render validated data and links route to `/charts?symbol=...` plus header
  links to Charts and Settings; loading/error/empty states name the missing
  dependency.
- [x] Automated coverage: `apps/server/test/news-calendar.test.ts` (fixture
  values, configured BLS/BEA keys, non-official link rejection, total provider
  failure, schema/hash identity), `apps/server/test/macro-routes.test.ts`
  (401 unauthenticated, 200 authenticated, no-store, no secrets),
  `apps/server/test/macro-fixture-server.test.ts` (real fixture server
  contract), `apps/web/test/news-calendar.test.tsx` (parser + views/states),
  Playwright `e2e/news-calendar.spec.ts` (displayed DOM values, sources,
  timestamps, release details, BLS/BEA placeholders and gaps equal validated
  API fixture; loading/empty/error naming dependency; complete Market Pulse
  navigation without an LLM), and extended `e2e/macro-regime.spec.ts` /
  `e2e/market-snapshot-watchlist.spec.ts`. `compose-smoke.mjs` and
  `verify-release-install.mjs` verify `/api/news/calendar` auth and shape.
  CI run `51801069392`: 58 test files / 415 tests passed against real
  Postgres, compose-smoke PASS, Playwright E2E 19 passed (including news
  calendar, macro regime, snapshot/watchlist, settings and design gates).

### Design

- [x] Dark-first tokens plus light theme retain `#131722` / `#ffffff`
  backgrounds and add accessible `--link` plus adjusted text/muted/up/down/warn
  tokens; `verifyThemeContrast` in `e2e/design-gate.spec.ts` asserts ≥4.5:1
  for text/link/state tokens on backgrounds/panels and primary button text, and
  ≥3:1 for focus ring contrast.
- [x] Complete Market Pulse dense responsive grid checked at **1366×768** and
  **1920×1080** in **dark** and **light** themes: no horizontal overflow, all
  sections and news/release placeholders visible, accessible names on visible
  interactive controls, keyboard Tab traversal reaches main controls with a
  visible focus indicator (`verifyKeyboardAndFocus`), working theme toggle.
- [x] Loading/error/empty states across regime, quote, snapshot tiles,
  Watchlist, Top Movers and news/release calendar keep workspace context,
  expose `role="status"`/`role="alert"` semantics and name the missing
  dependency (`Chartheart API`, Postgres, Coinbase, Alpaca, official RSS,
  Treasury, Fed H.10, BLS, BEA).
- [x] Evidence: `apps/web/test/*` view tests passed; Playwright design gate
  passed in CI `e2e` run `51801069392` in both themes and both viewports.

### Performance

- [x] Bundle budget: shell + Market Pulse JS gzip ≤300,000 B enforced by
  `pnpm bundle-budget` (also in `pnpm verify` and CI `build`). Measured in CI
  build run `51801069392`: **95,917 B gzip** (raw 348,075 B, 32% of budget).
- [x] Startpage budget: warm-cache Market Pulse interactive ≤**2.5 s**
  (**2,500 ms**, `E2E_STARTPAGE_BUDGET_MS=2500` in CI) measured by
  `e2e/performance.spec.ts` on the deterministic fixture Compose stack. The
  spec warms browser cache/module compilation, performs three reloads and
  waits until all Market Pulse sections and displayed values are ready
  (quote live, regime partial, snapshot/watchlist/movers/news-calendar ready),
  asserting median ≤ budget and logging/annotating samples.
  Evidence: CI `e2e` run `51801069392` measured warm-cache median **191 ms**
  (samples 191 ms, 156 ms, 291 ms; budget 2,500 ms).
- [x] Container caps unchanged and inside the 2 vCPU / 4 GB home-server
  budget: `postgres` 768 MB + `app` 768 MB + `worker` 512 MB = **2,048 MB**;
  asserted by `tests/compose-stack.test.ts`, `tests/release.test.ts`,
  `compose-smoke.mjs` and release install verification.

### Security

- [x] `/api/news/calendar` sits behind the existing Admin session, Origin/
  `Sec-Fetch-Site` mutation checks and CSRF protections; responses are
  `no-store`; no secrets, provider keys or registration keys appear in
  calendar payloads, placeholders or logs (tested with configured and missing
  BLS/BEA keys).
- [x] Official URL allowlist (`www.federalreserve.gov`, `home.treasury.gov`,
  `www.bls.gov`, `www.bea.gov`, HTTPS only, no credentials/port) and strict
  link/schema validation prevent arbitrary or injected URLs; RSS content is
  rendered as text as Untrusted Content with `rel="noopener noreferrer"`.
- [x] Existing controls preserved: single-Admin Argon2id auth/session/rate
  limits, Secret Vault fail-closed, provider registry capability gaps,
  append-only Audit Log, deterministic secret scan, AGPL license boundary
  (`pinets` and `@luxalgo/vela-pinets` absent from core manifests/lockfile),
  least-privilege tag-only release workflow and public-repo hardening.
  Evidence: CI run `51801069392` passed `typecheck`, `lint`, `test` (415
  tests), `build`, `bundle-budget`, `license-boundary` and `secret-scan` (240
  tracked files); no new secrets or local paths committed.

### Operations

- [x] Version bump to **0.2.0** in root and all workspace package manifests
  (`apps/server`, `apps/web`, `apps/worker`, `packages/db`, `packages/shared`,
  `packages/widget-catalog`, `services/pinets-worker`) and
  `deploy/Dockerfile` `ARG VERSION=0.2.0`; `compose.release.yaml` defaults to
  `ghcr.io/broda24/chartheart:0.2.0` with no build section.
- [x] Release metadata validated by
  `node scripts/release-meta.mjs --tag v0.2.0`; `docs/releases/v0.2.0.md`
  records M1 highlights, gate table, artifacts/upgrade/rollback notes and known
  limits with CI evidence from run `51801069392`.
- [x] CI/release integration extended: CI `e2e` env sets
  `E2E_STARTPAGE_BUDGET_MS=2500` and runs the new Playwright specs;
  `compose-smoke.mjs` verifies `/api/news/calendar`; release install
  verification checks the authenticated calendar endpoint shape. Existing M0
  release workflow, protected `release` environment, immutable SemVer/digest,
  SPDX SBOM and keyless Cosign pipeline remain unchanged.
- [x] Orchestrator follow-up completed: PR #15 merged `integration` into
  `main` at `ebf0301` with CI and CodeQL green (including CodeQL polynomial
  regex and double-unescape fixes); tag `v0.2.0` pushed; release workflow run
  `51802854978` published immutable image digest
  `ghcr.io/broda24/chartheart@sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`
  (tags `0.2.0`, `sha-ebf0301`, `latest`, `linux/amd64`), SPDX-2.3 SBOM
  `chartheart-0.2.0.spdx.json` (287 packages), keyless Cosign signature and
  clean-host verification PASS; GitHub Release v0.2.0 published with notes,
  digest link and SBOM asset; docs/release notes updated with final run
  IDs/digest. Live hardening verifier remains 18/18 PASS.

## M0 exit summary (historical)

**M0 exit summary (2026-12-25): all five categories are complete and v0.1.0 is
released.** `v0.1.0` is published at
https://github.com/Broda24/chartheart/releases/tag/v0.1.0 from tag `v0.1.0` on
`aa5d9fc` (PR #7) with image digest
`sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
SPDX-2.3 SBOM `chartheart-0.1.0.spdx.json` (287 packages) and a verified keyless
Cosign signature. The first release workflow run `51783063318` passed
validation and GHCR publication but its `verify-install` harness failed because
`postgres:17-alpine` was not pre-pulled under `--pull never`; PR #13 (merged to
`main` at `29212dc`, integration `de04cb4`) fixed the workflow and added the
read-only manual verifier. Clean-host verification run `51784929357` on `main`
then passed on a fresh GitHub-hosted runner, and the GitHub Release was
published. The protected release environment `release` has custom deployment
tag policy `v*`, the hardening verifier passes 18/18, and CI and CodeQL are
green on the main PRs.

## Function (M0 walking skeleton)

- [x] Single-Admin first-run setup with one-time token, setup closure,
  Argon2id password minimum 12, login backoff, per-IP rate limiting on setup
  and login routes, hashed sessions, idle/absolute
  expiry, Logout-all and `reset-password` CLI covered by Vitest, Playwright
  `e2e/auth.spec.ts` and `scripts/compose-smoke.mjs`.
- [x] Secret Vault AES-256-GCM encryption, keyring Docker secret mounted only
  into `app`, rotation/locked-vault fail-closed behaviour, provider settings
  and append-only Audit Log covered by unit/Postgres integration tests,
  `e2e/settings.spec.ts` and `compose-smoke`.
- [x] Coinbase BTC-USD live quote validation/freshness/error/recovery,
  authenticated REST snapshot and WebSocket stream feeding minimal Market
  Pulse covered by adapter/server tests, `e2e/market-pulse.spec.ts` and
  `compose-smoke`.
- [x] `/health` API/Postgres status, idempotent expand/contract migrations,
  Postgres job queue and worker heartbeat/job execution covered by tests,
  `compose-smoke`, `e2e` and release install verification
  (`scripts/verify-release-install.mjs`).
- [x] Release workflow `verify-install` job pulls the published image by
  digest on a fresh runner (no local build), pre-pulls external Postgres,
  starts [`compose.release.yaml`](../../compose.release.yaml) and verifies
  health, SPA, setup/auth, vault, Market Pulse endpoint, DB/worker and caps
  before creating the GitHub Release.
- [x] Live release run: tag `v0.1.0` on `aa5d9fc` pushed. Release workflow run
  `51783063318` passed `validate-release` and `publish-ghcr-image` (digest
  `sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
  tags `:0.1.0`, `:sha-aa5d9fc`, `:latest`, SPDX-2.3 SBOM with 287 packages,
  keyless Cosign signed/verified, anonymous GHCR pull succeeded). Its initial
  `verify-install` failed because `postgres:17-alpine` was not pre-pulled under
  `--pull never`; PR #13 fixed the release workflow. Clean-host verification
  run `51784929357` (`verify-release.yml`, read-only, fresh GitHub-hosted
  runner) then passed. GitHub Release
  [v0.1.0](https://github.com/Broda24/chartheart/releases/tag/v0.1.0) was
  published with notes, digest link and SBOM asset.

## Design

- [x] Dark-first design tokens with light theme from the approved prototype;
  tabular numerals, accessible labels/aria states and explicit loading/empty/
  stale/error states.
- [x] Compact Playwright design gate in `e2e/design-gate.spec.ts` (CI `e2e`
  job): login, Settings and Market Pulse at **1366×768** and **1920×1080** in
  **dark** and **light** themes; asserts no horizontal overflow, visible and
  accessible controls/labels and a working theme switch.
- [x] Run `pnpm test:e2e` (CI `e2e` job) with Playwright Chromium against the
  Compose stack; failure screenshots/traces retained by Playwright config.
  Passed in CI on the main PRs, including the compact design gate.

## Performance

- [x] JS gzip budget for shell + Market Pulse ≤300 kB enforced by
  `pnpm bundle-budget` (also run in `pnpm verify` and CI `build` job). Measured
  v0.1.0 production build: **79,044 B gzip** (79.0 kB, 26.3% of the 300,000 B
  budget; Vite asset `index-DGQuggaM.js` 266,194 B raw). Lazy route budgets
  (Chart core ≤650 kB, browser Pine ≤600 kB) apply when those routes arrive in
  M2/M3.
- [x] Container budgets inside the 2 vCPU / 4 GB home-server allocation:

  | Service | Memory cap | Host port | Verified by |
  | --- | --- | --- | --- |
  | `postgres` | 768 MB (`mem_limit`/`memswap_limit`) | none | `compose-smoke` + release install check |
  | `app` | 768 MB | `${CHARTHEART_PORT:-3000}:3000` | `compose-smoke` + release install check |
  | `worker` | 512 MB | none | `compose-smoke` + release install check |

  Total core caps = **2,048 MB** (2 GB), leaving headroom inside 4 GB for
  Docker/Arcane/reverse proxy/page cache. Optional PineTS worker later adds
  768 MB (2.75 GB total). Compose tests assert caps in both `compose.yaml` and
  `compose.release.yaml`; the caps were re-confirmed in clean-host verification
  run `51784929357`.
- [x] Warm-cache Market Pulse interactive ≤2.5 s and Chart route ≤3.0 s are
  measured in later browser performance gates when those full routes arrive;
  M0 verifies the initial shell loads and the minimal Market Pulse flow in
  Playwright.

## Security

- [x] Public-repo hardening checks are encoded in
  `scripts/verify-github-hardening.mjs` (18 checks including the release
  environment) with fixture tests in `tests/github-hardening.test.ts`:
  collaborator-only Issues/PRs, protected `main` with five required checks,
  read-only default Actions token, fork approval for all external
  contributors, zero self-hosted runners, secret scanning/push protection,
  Dependabot, CodeQL, no `pull_request_target`. Live repository status is
  recorded in the hardening runbook.
- [x] Release workflow least privilege: triggered only by `v*.*.*` tag push,
  top-level `permissions: contents: read`, protected GitHub environment
  `release` restricted to tags `v*`, job-level minimal writes (`packages:
  write`, `id-token: write`, `contents: write`) only where required, no
  third-party secrets beyond `GITHUB_TOKEN`, no `write-all`.
- [x] Supply chain: immutable SemVer tag pre-check/fail-closed, `sha-<short>`
  tag, stable-only `latest`, OCI labels (source/revision/version/title/
  description), SPDX SBOM attached to the GitHub Release, keyless Cosign
  signature on the digest verified in-workflow.
- [x] Deterministic local secret scan (`pnpm secret-scan`) blocking; no
  committed secrets, credentials, personal paths or generated artifacts;
  public-release hygiene runbook. Runtime secret protections: pino redaction,
  no key values returned by API/DOM/logs, locked vault HTTP 423, append-only
  audit trigger, keyring only in `app` secret.
- [x] AGPL separation baseline: `pnpm license-boundary` checks all workspace
  manifests and `pnpm-lock.yaml` exclude `pinets` and
  `@luxalgo/vela-pinets` from the core workspace; the optional PineTS add-on
  stays a separate AGPL-3.0-only image/profile with its own lockfile, SBOM and
  notices, disabled by default and never in the core build/image.
- [x] No mock production data path: `compose.yaml` and `compose.release.yaml`
  use the official Coinbase/AI provider endpoints and contain no AI fixture;
  `compose.e2e.yaml` fixture services/scripts (Coinbase, macro, `ai-fixture`)
  are test-only and excluded from production/release Compose (asserted by
  `tests/compose-stack.test.ts` and `tests/release.test.ts`).
- [x] Live verification: protected GitHub environment `release` exists with
  custom deployment tag policy `v*`; GHCR package visibility is public and
  anonymous fresh-runner pulls succeeded; verifier passes **18/18** with
  `--expect-visibility public`; CodeQL is green on `main` after the auth
  rate-limiting and linear trailing-slash fixes; Cosign/SBOM verified in
  release run `51783063318`.

## M3 Quant Workspace (tickets 40–45, v0.4.0)

Ticket 40 lands the BYOK AI provider registry (DeepSeek direct, optional
OpenCode Go, OpenAI-compatible, local-only Ollama/vLLM) on AI SDK 7, explicit
model selection (Auto/Local-only/explicit), Settings model discovery, validated
persistent `UIMessage`/data-part chat storage (`quant_threads`,
`quant_messages`), SSE streaming with disconnect/error handling, the Charts
toolbar Quant panel and deterministic stub/local-fixture tests. Ticket 41 adds
the server-enforced tool registry, read-only grounded tools, typed tool
receipts/plan cards and append-only run/step/tool audit records. Ticket 42 adds
the validated, source-cited AI Daily Brief on Market Pulse with explicit
no-provider unavailable state, safe Markdown, per-snapshot Postgres persistence
and deterministic regenerate/replace semantics. Ticket 43 adds read-only Quant
chart annotations: validated ephemeral overlay specs derived from real
active-chart bars, labelled Vela overlays with clear/undo and safe chart-change
reset, and additive stub-model E2E coverage. Ticket 44 adds the Pine strategy
draft/plan card, server-side one-time Approval Gate, isolated network-none
`pinets-worker` backtest sandbox, authoritative `BacktestRequest`/
`BacktestResult` contract with golden backtest and chart trade markers. Ticket
45 owns Audit viewer/export/retention, the persistent global + per-provider
Kill Switch, CLI support, E2E coverage and the v0.4.0 release gate
preparation/version bump.

### Ticket 45 — Audit Log viewer/export/retention, Kill Switch & v0.4.0 gate

- [x] **Audit Log viewer/export**: Admin-only `/audit` page with category
  (`auth`, `admin`, `provider`, `agent`, `approval`, `backtest`,
  `kill_switch`, `retention`), action, provider, outcome and ISO date-range
  filters, bounded pagination, dark/light responsive layouts, loading/empty/
  error states and escaped fixed-shape metadata rendering (no raw HTML,
  secrets or raw chat). `GET /api/audit/events` and `GET /api/audit/export`
  are Admin/no-store protected and honor filters; export is bounded JSON with
  `application/json; charset=utf-8`, `Content-Disposition: attachment` and
  `Cache-Control: no-store`. No update/delete Audit HTTP APIs exist; the
  repository stays insert-only and the Postgres trigger still rejects ordinary
  UPDATE/DELETE.
- [x] **Audit coverage and retention**: shared fixed-shape actions/outcomes/
  metadata extended for auth (setup/login succeeded/failed/throttled/logout/
  logout_all without passwords/tokens), Kill Switch/provider control,
  retention and blocked/cancelled Quant/backtest actions. Retention
  `CHARTHEART_AUDIT_RETENTION_DAYS` defaults to **90** and validates a minimum
  of **30** (`CHARTHEART_AUDIT_RETENTION_DAYS` wired in app/worker Compose).
  Workers run a periodic retention job (testable/injected clock) and DB CLI
  adds `prune-audit [--days N]`; both prune through the controlled
  `chartheart_prune_audit_events(cutoff)` DB function (migrations `0022`/
  `0023`, delete-flag only inside the function) and record
  `audit.retention.pruned` with retentionDays/cutoff/prunedCount metadata.
- [x] **Persistent global + per-provider Kill Switch**: expand/contract
  migrations `0020_expand_control_state` / `0021_contract_control_state` add
  default-off `kill_switch_state` and default-empty `provider_controls`
  (credentials retained separately in the vault). Admin API
  `GET /api/control/state`, `POST /api/control/kill-switch`,
  `POST /api/control/providers/:provider` (session + Origin + Sec-Fetch-Site +
  CSRF), topbar control/status and paused banner visible across pages,
  Settings provider Disable/Enable controls. DB CLI adds validated
  `kill-switch status|enable|disable` and `provider status|disable|enable`
  with fixed `cli` actor and audit transitions; every transition is audited
  with actor/provider/outcome and fixed metadata. State survives restart and
  is only re-enabled manually.
- [x] **Global pause blocking/abort/cancel**: new Quant chat/model resolution,
  AI Daily Brief generation (`getCurrent` explicit unavailable reason), Quant
  tool execution (blocked receipt/audit) and strategy approval/backtest enqueue
  return explicit `423 kill_switch_active` errors and audit blocked outcomes.
  Enabling cancels queued/running backtests, approvals and `backtest_run` jobs
  terminally with `kill_switch_active` (no auto-execution after re-enable;
  fresh approval required). Active Quant chat and Daily Brief runs abort
  best-effort via `AbortController` + periodic control-state checks and persist
  aborted outcomes/audits. The worker refuses/terminates claimed jobs while
  paused; the running backtest worker checks the Kill Switch while spool
  polling, writes the existing spool cancel marker (killing the sandbox
  child), maps/audits cancelled outcomes and preserves the 60 s timeout/cancel
  contract.
- [x] **Per-provider disable**: runtime blocks AI calls through
  `ProviderSettingsService.getProviderRuntime`/connection tests, market-data/
  quote/background feed calls and macro/background source refresh with explicit
  `provider_disabled` errors/gaps and no network call; disabled AI providers
  are excluded from Auto/Local-only model resolution (Local-only never falls
  back to cloud); disabled data providers remove cached fallback for that
  provider while other providers, deterministic Charts, Market Pulse sections
  and native indicators keep working. Encrypted credentials remain stored.
- [x] **Tests/E2E/security**: shared audit/control/config tests, DB unit +
  Postgres integration tests (pruning window/minimum, trigger protection,
  idempotent migrations, control persistence, queued/running cancellation and
  audit), server unit tests (control routes/CSRF, audit filters/export/access/
  no mutation APIs, auth audit events without secrets, provider disable runtime
  and market/macro/feed no-network gaps, Kill Switch chat/brief/tool/approval
  blocking and active-run abort), worker tests (paused refusal/termination,
  spool cancel marker/timeout preservation, cancelled audit, retention
  scheduler) and web tests (Audit page states/escaped metadata, disabled
  provider card, paused notices, nav/banner markup). New Playwright
  `e2e/kill-switch-audit.spec.ts` sorts after `e2e/auth.spec.ts` and covers
  unauthenticated access, Audit filters/export/no secrets, UI/CLI Kill Switch
  toggle + reload persistence, blocked Quant/backtest, charts/Market Pulse
  availability, provider disable credential retention and cleanup/reset so
  later specs are unaffected. Safe default-off/control-state and Audit
  read/export checks extended in `compose-smoke.mjs` and
  `verify-release-install.mjs` without destabilizing smoke.
- [x] **v0.4.0 release gate preparation**: version **0.4.0** across root and
  workspace manifests (`services/pinets-worker`), `addons/pinets/package.json`
  + lockfile version fields, `deploy/Dockerfile`, `addons/pinets/Dockerfile`,
  `compose.release.yaml` defaults/comments, `compose.yaml` add-on build arg,
  `apps/server/src/pinets/constants.ts` version/source URL and version tests;
  `docs/releases/v0.4.0.md` records M3 overview/highlights and all five gate
  categories honestly (CI/release digest evidence recorded during release, no
  false release claim); README and release-gates updated; add-on checks and
  `node scripts/release-meta.mjs --tag v0.4.0` pass.

- [x] Local gates: `pnpm verify` (typecheck, lint, full Vitest suite, build,
  bundle budget, license boundary, secret scan). Merged ticket 40–43
  measurements: shell + Market Pulse (incl. AI Daily Brief) **128,787 B** gzip
  (budget 300,000 B); lazy Chart route incl. Quant panel/annotations
  **550,618 B** gzip (budget 650,000 B).
- [x] Provider routing/security tests: catalog/Auto/Local-only/explicit
  routing, no cloud fallback, failures stop without switching, missing/
  invalid/vault-locked errors, secret-free responses/logs/audit/persisted chat,
  config-only local saves and model discovery.
- [x] Persistence/SSE stub tests: deterministic `MockLanguageModelV4` at the
  AI SDK model boundary plus real AI SDK provider instances against a local
  HTTP fixture; UIMessage/data-part validation, stable IDs, reload persistence,
  disconnect/abort partial persistence; Postgres store integration test
  (`packages/db/test/quant-chat.integration.test.ts`, runs when
  `CHARTHEART_TEST_DATABASE_URL` is available in CI).
- [x] Browser E2E: `e2e/charts-quant.spec.ts` (runs after `auth.spec.ts`) with
  test-only `compose.e2e.yaml` `ai-fixture` service and
  `scripts/ai-fixture-server.mjs`; covers unavailable/empty/streaming/error
  states, Settings BYOK config/model discovery/invalid keys, SSE streaming,
  reload persistence, provider/model metadata, Local-only no-fallback, theme/
  viewport fit and no secret/external requests. Docker E2E is verified in CI.
- [x] **Ticket 41 — tool registry, read-only tools & audit trail**:
  - [x] Registry enforces `auto`/`approval`/`forbidden` server-side; unknown,
    approval and forbidden calls are rejected without execution and audited as
    denied/blocked; only the five read-only auto tools are advertised to the
    model provider (internal guard stripped by model middleware); no
    order-execution tool exists.
  - [x] `market_snapshot`, `macro_regime`, `watchlist_get`, `news_calendar` and
    `chart_context` use strict Zod input/output validation over existing
    `MarketDataService`/`MacroRegimeService`/`WatchlistStore`, bounded outputs,
    typed citations/gaps/errors and `untrusted_data` envelopes; optional
    validated `chartContext` comes from the Charts workspace.
  - [x] Typed `data-quant-tool-receipt`/`data-quant-plan-card` data parts are
    validated on stream, persistence and bootstrap; invalid parts are skipped
    safely; Quant UI renders accessible receipts/citations/gaps/plan cards
    while preserving theme/viewport fit and bundle budgets.
  - [x] Existing append-only `audit_events` (no new migration) records
    `quant.run.started/completed/failed`, `quant.step.completed` and
    `quant.tool.completed/failed/blocked` metadata (name, args hash/sanitized
    summary, model, status, duration, tokens/counts when available) without
    raw chat, tool payloads, injection text or secrets.
  - [x] Prompt-injection fixture headline in the test-only macro RSS feed
    cannot trigger writes, alter policy or expose secrets/settings; validation
    failures surface as typed errors/receipts without crashing the stream.
  - [x] Stub/fixture E2E (`e2e/charts-quant.spec.ts`) covers a grounded query
    with receipts/citations/plan card and reload persistence, a rejected
    forbidden tool call, and an untrusted-news injection attempt, including
    audit records, unchanged provider settings, no secret/injection leakage,
    themes/viewports and no external requests. Server/shared/web/DB/fixture
    tests cover the same contracts; production Compose remains fixture-free.
  - [x] Local gates: `pnpm verify` (typecheck, lint, full Vitest suite, build,
    bundle budget, license boundary, secret scan). Latest measurements: shell +
    Market Pulse **98,156 B** gzip (budget 300,000 B); lazy Chart route incl.
    Quant tool receipts/plan cards/annotations **550,619 B** gzip (budget
    650,000 B). Docker Postgres/E2E jobs run in CI.
- [x] **Ticket 42 — AI Daily Brief on Market Pulse**:
  - [x] Strict shared contracts for brief snapshot identity, citations, run
    metadata, bounded safe Markdown, citations/gaps, model output and current/
    generate responses; server derives the snapshot from validated read-only
    `macro_regime` + `market_snapshot` tools and passes only validated data,
    citation IDs and gaps to the model (never secrets/settings/audit/other
    chats/provider payloads).
  - [x] Deterministic server validation rejects raw HTML, unsafe links,
    unknown/mismatched citation IDs or markers, invented/fabricated numeric
    values, forecast/recommendation language, missing current score/labels/
    inputs/tiles and missing gap descriptions; one repair attempt is allowed
    and rejected output is never persisted or shown, audited as
    `quant.daily_brief.failed`.
  - [x] `GET /api/quant/daily-brief` returns explicit `unavailable` when no AI
    provider is ready (no persisted row/model call), `empty` for the current
    snapshot, or persisted `ready`; `POST /api/quant/daily-brief/generate`
    supports idempotent `generate` and atomic `regenerate` replacement
    (`quant_daily_briefs`, `0016_expand_quant_daily_briefs` /
    `0017_contract_quant_daily_briefs`, one active row per `snapshot_hash`,
    revision/created/replaced timestamps, concurrent guard `409
    brief_generation_in_progress`), Admin/Origin/CSRF/no-store protected and
    audited via `quant.daily_brief.completed/failed/unavailable` metadata
    without raw Markdown/prompts/secrets.
  - [x] Market Pulse AI Daily Brief card renders loading, unavailable (reason
    + Settings link), empty, generating, error, ready (safe dependency-free
    Markdown without `dangerouslySetInnerHTML`, citations, explicit gaps,
    provider/model/mode/revision/snapshot/run metadata) and regenerate/replace
    action in dark/light themes at 1366×768 and 1920×1080 without changing
    deterministic Market Pulse or navigation.
  - [x] Test coverage: shared contract tests, validation/repair/gap/no-fabrication
    and unavailable/error/concurrency service tests
    (`apps/server/test/daily-brief.test.ts`), real AI SDK 7 + test-fixture
    provider HTTP test against committed golden snapshot
    (`apps/server/test/daily-brief-http.test.ts`,
    `apps/server/test/fixtures/daily-brief-golden.json`), fixture-server
    scenario tests, Postgres store integration
    (`packages/db/test/daily-brief.integration.test.ts`), safe Markdown/panel
    web tests and self-contained Playwright `e2e/daily-brief.spec.ts` covering
    no-provider unavailable Market Pulse, stub-model generate/citations/gaps/
    Markdown/reload/regenerate/invalid rejection, themes/viewports, audit and
    no secret/external requests. Compose smoke/release verifiers check the
    protected unavailable state; production Compose remains fixture-free.
  - [x] Local gates: `pnpm verify` (typecheck, lint, full Vitest suite, build,
    bundle budget, license boundary, secret scan). Local run: 76 test files /
    540 tests passed (11 Postgres integration files skipped without
    `CHARTHEART_TEST_DATABASE_URL`); shell + Market Pulse **128,787 B** gzip
    (budget 300,000 B) and lazy Chart route **547,091 B** gzip (budget
    650,000 B); license-boundary and secret-scan PASS. Docker Postgres
    integration and Playwright E2E are verified in CI.
- [x] **Ticket 43 — Quant chart annotations (ephemeral)**:
  - [x] `chart_annotate` reconciled as allowlisted read-only `auto` tool (no
    approval required for ephemeral overlays; no persistent write executed by
    the model; approval/forbidden/unknown policy remains server-enforced).
  - [x] Deterministic overlay computation from validated active-chart bars
    (trendline/higher-low line, range high/low, support shelf, demand/supply
    zones, unfilled FVG, liquidity sweep markers) with strict Zod schemas,
    stable IDs, canonical precision, zone bounds/style facts/source metadata,
    limits (10 overlays / 4 points), typed errors/gaps for missing/empty/
    insufficient context and no overlays on error.
  - [x] Quant panel applies streamed typed `data-quant-chart-annotations` parts
    to the active chart cell as labelled Vela drawings plus an accessible
    ephemeral overlay list (labels, prices, source/freshness, Remove, Clear
    annotations, Undo); overlays stay out of persisted workspace drawings and
    reset on symbol/timeframe/range, cell/layout/saved-layout change or reload.
  - [x] Additive fixture scenarios `annotations-explain`, `annotations-mark`,
    `annotations-invalid`; `e2e/charts-quant.spec.ts` stub-model E2E covers
    explain, mark-zones, clear/undo, symbol/timeframe reset, invalid-context
    error without overlays, DOM/screenshot label+price verification against
    validated chart API bars, no console errors and no external requests.
    Production Compose remains fixture-free.
  - [x] Local `pnpm verify` PASS (74 test files / 537 tests passed, 27 skipped
    locally; Postgres/E2E jobs in CI): shell + Market Pulse **98,156 B** gzip;
    lazy Chart route **550,619 B** gzip (budgets 300,000 B / 650,000 B).
- [x] **Ticket 44 — Strategy draft, Approval Gate & server Backtest**:
  - [x] `pine_draft` approval-class draft tool (advertised to Quant as
    draft-only; reserved `backtest_run`/`watchlist_add` remain blocked) creates
    a persisted plan card and pending one-time Approval Gate bound to plan hash
    (code + symbol + timeframe + snapshot + parameters + cost model + initial
    capital) via `quant_strategy_plans`/`quant_approvals`
    (`0018_expand_quant_strategy` / `0019_contract_quant_strategy`). Single
    symbol only, Pine v6 `strategy()` validation, bounded parameters/capital,
    max 5,000 bars from validated market history, content snapshot identity,
    no execution before explicit Admin approval.
  - [x] Approval endpoints `GET/POST /api/quant/approvals/:id(/approve|deny)`
    and `GET /api/quant/backtests/:id` are Admin/Origin/`Sec-Fetch-Site`/CSRF
    protected, `no-store`, 10-minute expiry via injected clock, single-use and
    reject mismatched user/session/run/toolCallId/args/plan hash, denied,
    expired, replayed or failed states with structured errors and audit
    records (`approval.requested/approved/denied/expired/rejected`,
    `backtest.queued/started/completed/failed`) without raw code/chat/secrets.
  - [x] Approved execution only enqueues a `backtest_run` Postgres job
    (`maxAttempts: 1`) and runs in the isolated AGPL `pinets-worker` sandbox:
    separate AGPL image/SBOM, `pinets` profile, `network_mode: none`, no
    secrets/DB env, non-root UID 1000, read-only rootfs + `/tmp` tmpfs,
    `cap_drop: ALL`, `no-new-privileges:true`, explicit
    `deploy/pinets-seccomp.json`, `pids_limit: 64`, 768 MB/1.0 CPU, spool-only
    write access, concurrency 1, 60 s timeout kill and cancel markers. The
    HTTP preview is split into `pinets-preview` on the internal core network
    (`CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090`, 256 MB/0.5 CPU).
    Core worker/API code never imports or evaluates PineTS/scripts.
  - [x] Strict `BacktestRequest`/`BacktestResult` contracts persist code,
    parameters, symbol, timeframe, range, snapshot ID/hash+bars, cost model,
    initial capital, engine `pinets 0.13.2` metadata, metrics (net/gross
    profit, max drawdown amount/percent, win rate, profit factor, Sharpe,
    Sortino, CAGR, final equity, trade counts), per-bar equity curve, trade
    ledger (9,000 cap with explicit truncation warning), assumptions,
    warnings, parity note and disclaimer. Worker validates request/approval/
    result integrity and stores structured failures.
  - [x] Quant UI renders safe Pine code, parameters/hashes, 10-minute expiry
    countdown and explicit Approve/Deny controls (no actions when expired/
    denied/used), authoritative running/result/error cards with metrics/equity/
    trade table/warnings/engine metadata, reload persistence via server
    bootstrap approvals/backtests, and distinct labelled server trade markers
    on the active chart that reset on context/cell/layout changes and never mix
    with the preview-only Pine iframe or persisted workspace drawings.
  - [x] Tests/security/E2E: addon golden EMA cross backtest (exact metrics/
    trades/equity/snapshot hash), request/bar/trade-cap validation and spool
    timeout/cancel/invalid-request tests (`cd addons/pinets && npm test`);
    shared contract/hash tests; server approval mismatch/expiry/single-use/
    denial/enqueue tests; worker spool protocol/timeout/invalid-result/replay
    tests; web parser/card/marker tests; compose/release hardening tests
    asserting sandbox isolation, seccomp profile, limits and absence of
    secrets/network/DB env; deterministic fixture scenarios `strategy-draft`/
    `strategy-draft-invalid`; `e2e/charts-strategy-backtest.spec.ts` (CI starts
    `--profile pinets`) covers tampered approval rejection, plan → approve →
    isolated result → chat + chart markers → reload persistence → timeframe
    reset, plus deny/expired/failed error paths and audit checks. Ticket 45
    still owns Audit viewer/retention, Kill Switch and v0.4.0 release.
  - [x] Local verification PASS: `pnpm verify` (typecheck, lint, 82 test files
    passed / 12 skipped = 94 files; 580 tests passed / 30 skipped = 610 tests;
    build, bundle budget, license-boundary and secret-scan PASS) and
    `cd addons/pinets && npm ci && npm run typecheck && npm test` (preview
    assets raw 2,674,242 B gzip **718,312 B**, budget 1,100,000 B; self-hosted
    `pine-worker.js` raw 1,029,307 B gzip **273,089 B**, budget 600,000 B;
    addon backtest/golden/sandbox tests **6/6 passed**). Bundle budgets: shell
    + Market Pulse **128,786 B** gzip (budget 300,000 B, 42.9% used); lazy Chart
    route incl. Quant panel/strategy cards/chart trade markers **559,506 B**
    gzip (budget 650,000 B, 86.1% used). Docker Postgres integration and
    Playwright E2E are verified in CI (`compose-smoke` stays core-only;
    `e2e` starts `--profile pinets`).

### M3 exit gates checklist (v0.4.0, tickets 40–45)

All five gate categories are blocking. Local gate evidence for ticket 45 is
recorded here; CI run IDs, immutable image digest, SBOM/Cosign and clean-host
release verification are recorded during the v0.4.0 release action.

- [x] **Function**: tickets 40–44 Quant workspace features plus ticket 45
  Audit Log viewer/filters/JSON export/no mutation APIs, auth audit events,
  configurable 90-day/minimum-30-day retention with worker periodic job and CLI
  `prune-audit`, persistent global/per-provider Kill Switch with API/UI/CLI,
  blocking + active-run abort + queued/running backtest/job cancellation with
  spool cancel marker and 60 s timeout preserved, per-provider disable at
  runtime with structured `provider_disabled` gaps/errors and no network calls,
  charts/Market Pulse/deterministic features remaining available. Covered by
  shared/DB/server/worker/web tests, Postgres integration tests (skipped locally
  without `CHARTHEART_TEST_DATABASE_URL`), `e2e/kill-switch-audit.spec.ts` and
  extended `compose-smoke`/`verify-release-install` checks; Docker Postgres/E2E
  jobs run in CI.
- [x] **Design**: Audit page, topbar Kill Switch control/status, paused banner,
  Settings disabled-provider badges/Enable controls and Quant/Daily Brief
  paused notices use existing dark/light tokens, accessible labels/ARIA and
  responsive layouts without horizontal overflow at 1366×768 and 1920×1080;
  web component tests and new E2E assertions cover states, and existing design
  gate remains in CI E2E.
- [x] **Performance**: bundle budgets remain enforced (`pnpm bundle-budget`:
  shell + Market Pulse ≤300,000 B gzip; lazy Chart route ≤650,000 B gzip);
  ticket 45 adds no new dependency and the Audit page stays in the shell
  budget (local v0.4.0 build: shell + Market Pulse **132,986 B** gzip, lazy
  Chart route **559,604 B** gzip); Kill Switch checks are bounded timers
  cleared at run end and disabled providers avoid network calls; existing
  warm-cache Market Pulse ≤2.5 s, Chart ≤3.0 s and ≥55 fps gates remain in
  `e2e/performance.spec.ts`; container caps remain 2,048 MB core / 2,816 MB
  optional add-on profile.
- [x] **Security**: Audit routes are Admin/no-store, export uses
  attachment/content-type/no-store, query store is read-only and no
  update/delete APIs exist; append-only trigger protects ordinary UPDATE/DELETE
  while controlled retention function is the only prune path; auth audit
  events omit passwords/tokens; control mutations require Origin/Sec-Fetch-Site/
  CSRF and audit every transition; provider disable retains encrypted vault
  rows and blocks calls before network/decryption; no secrets/raw chat in
  audit/export/logs/DOM; existing M0/M1/M2 auth/vault/CSRF/AGPL-boundary/
  secret-scan gates remain; add-on AGPL separation remains unchanged (core
  manifests/lock/SBOM/image Pine-free).
- [x] **Operations**: version **0.4.0** across manifests/add-on/Dockerfiles/
  Compose/constants; `CHARTHEART_AUDIT_RETENTION_DAYS` wired in app/worker;
  migrations `0020`–`0023` idempotent expand/contract; DB CLI commands
  documented; `node scripts/release-meta.mjs --tag v0.4.0` passes; add-on
  `npm ci && npm run typecheck && npm test` passes; `compose-smoke` and
  `verify-release-install` add safe default-off control-state/Audit checks;
  `docs/releases/v0.4.0.md`, README and release-gates updated honestly with
  release evidence pending the release action.

## Operations

- [x] Compose release/install path: [`compose.release.yaml`](../../compose.release.yaml)
  has no `build:` section, overrides `app`/`worker` with the published GHCR
  image (tag/digest via `CHARTHEART_IMAGE`) and preserves caps/ports/secrets/
  healthchecks. Clean-host install, env placeholders, Docker secret files and
  upgrade path documented in
  [`docs/operations/release-install.md`](release-install.md).
- [x] Arcane click-update and rollback runbook in
  [`docs/operations/arcane-updates.md`](arcane-updates.md): no auto-deploy,
  pin tag/digest, separate DB/keyring backup and Proxmox snapshot guidance,
  verification checklist, rollback via previous tag/digest or snapshot.
- [x] Dependency update policy in
  [`docs/operations/dependency-updates.md`](dependency-updates.md): Dependabot
  newest-stable updates, grouped Vela/Pine stack, green required checks,
  native auto-merge option, red blocks/alerts, reproducible lockfile + digest.
- [x] Release workflow validates tag equals `v<package.json version>`, release
  notes file exists, runs `pnpm verify`, refuses existing immutable SemVer
  tags, publishes `linux/amd64` image, signs/SBOMs and creates a published
  GitHub Release with release notes, digest link and SBOM asset; reruns fail
  closed rather than overwrite tags/releases. Release verification pre-pulls
  the published core digest and external Postgres image before `--pull never`;
  a read-only `verify-release.yml` workflow_dispatch can re-verify any
  immutable published digest on a fresh runner.
- [x] Live release run and clean-host install verification recorded on GitHub
  Release `v0.1.0`
  (https://github.com/Broda24/chartheart/releases/tag/v0.1.0): GHCR package
  public; `release` environment configured and protected; digest, SBOM asset
  `chartheart-0.1.0.spdx.json` and keyless Cosign signature verified;
  clean-host verification run `51784929357` passed. PR #13 fixed the initial
  `verify-install` harness failure for future tagged releases; all M0 exit
  gates are complete.

## Commands to re-run gates

```bash
pnpm install --frozen-lockfile
pnpm verify                    # typecheck, lint, test, build, bundle budget, license boundary, secret scan
(cd addons/pinets && npm ci && npm run typecheck && npm test)  # AGPL add-on build/checks/budgets
pnpm test:e2e                  # Playwright E2E + design gate against Compose stack (CI: --profile pinets)
node scripts/compose-smoke.mjs # core-only full stack smoke on Docker host (CI compose-smoke)
node scripts/verify-pinets-image.mjs --image chartheart-pinets:local --expected-version 0.4.0 --port 18090
node scripts/check-sbom-boundary.mjs --mode core --file chartheart-0.4.0.spdx.json
node scripts/check-sbom-boundary.mjs --mode addon --file chartheart-pinets-0.4.0.spdx.json
node scripts/release-meta.mjs --tag v0.4.0
node scripts/verify-github-hardening.mjs --repo Broda24/chartheart --expect-visibility public
gh workflow run verify-release.yml -f image_ref=ghcr.io/broda24/chartheart@sha256:<v0.4.0-core-digest>
```
