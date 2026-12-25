# Optional PineTS Worker placeholder

`@chartheart/pinets-worker` is the core-workspace placeholder for the optional,
separately packaged PineTS add-on.

- It is **optional** and **disabled by default**; the core app, worker and
  default Compose stack do not depend on it or bundle PineTS code.
- The actual AGPL-3.0-only add-on now lives outside the pnpm workspace in
  [`addons/pinets`](../../addons/pinets): separate npm lockfile, `pinets-worker`
  image/Dockerfile, Compose profile `pinets`, LICENSE/NOTICE, browser preview
  app and separate SBOM. This placeholder package contains no PineTS runtime
  dependency and no execution logic; server-side backtests arrive in the Quant
  milestone.
