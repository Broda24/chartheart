import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@chartheart/shared/display": fileURLToPath(
        new URL("../../packages/shared/src/display.ts", import.meta.url),
      ),
      "@chartheart/shared/catalog": fileURLToPath(
        new URL("../../packages/shared/src/catalog.ts", import.meta.url),
      ),
      "@chartheart/shared/quant": fileURLToPath(
        new URL("../../packages/shared/src/quant.ts", import.meta.url),
      ),
      "@chartheart/shared/daily-brief": fileURLToPath(
        new URL("../../packages/shared/src/daily-brief.ts", import.meta.url),
      ),
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    manifest: true,
  },
});
