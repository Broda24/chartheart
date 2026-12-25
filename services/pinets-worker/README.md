# Optional PineTS Worker (placeholder)

`@chartheart/pinets-worker` is the placeholder for the optional, separately
packaged PineTS add-on.

- It is **optional** and **disabled by default**; the core app, worker and
  default Compose stack must not depend on it or bundle PineTS code.
- The add-on will be shipped as its own AGPL-3.0-only image and Compose profile
  with its own license notices and SBOM.
- This skeleton contains no PineTS runtime dependency and no execution logic.
  Packaging, sandboxing and licensing gates arrive with the dedicated Pine
  tickets.
