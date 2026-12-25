import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import { extractEmbeddedWorker } from "./scripts/worker-source.mjs";

/**
 * The add-on always passes `workerUrl` to `PineWorkerEngine`, so the ~1 MB
 * inline Blob worker literal shipped in `@luxalgo/vela-pinets` is dead code in
 * this build. Replace it with an empty string so the main bundle stays within
 * its budget and the single self-hosted `pine-worker.js` asset is the only
 * worker source shipped.
 */
function stripEmbeddedPineWorker() {
  return {
    name: "chartheart-strip-embedded-pine-worker",
    enforce: "pre",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").endsWith("@luxalgo/vela-pinets/dist/index.js")) {
        return null;
      }
      const extracted = extractEmbeddedWorker(code);
      if (extracted === null) {
        throw new Error(
          "Could not locate the embedded @luxalgo/vela-pinets worker literal to strip",
        );
      }
      return {
        code: `${code.slice(0, extracted.start)}""${code.slice(extracted.end)}`,
        map: null,
      };
    },
  };
}

const velaNotice = readFileSync(join(import.meta.dirname, "VELA-NOTICE"), "utf8");

export default defineConfig({
  base: "./",
  plugins: [stripEmbeddedPineWorker()],
  define: {
    __CHARTHEART_VELA_NOTICE__: JSON.stringify(velaNotice),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2023",
  },
});
