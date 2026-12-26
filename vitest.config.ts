import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

function src(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

export default defineConfig({
  resolve: {
    alias: {
      "@chartheart/shared/display": src("./packages/shared/src/display.ts"),
      "@chartheart/shared/catalog": src("./packages/shared/src/catalog.ts"),
      "@chartheart/shared/quant": src("./packages/shared/src/quant.ts"),
      "@chartheart/shared/daily-brief": src("./packages/shared/src/daily-brief.ts"),
      "@chartheart/shared": src("./packages/shared/src/index.ts"),
      "@chartheart/db": src("./packages/db/src/index.ts"),
      "@chartheart/widget-catalog": src("./packages/widget-catalog/src/index.ts"),
      "@chartheart/server": src("./apps/server/src/index.ts"),
      "@chartheart/worker": src("./apps/worker/src/index.ts"),
      "@chartheart/pinets-worker": src("./services/pinets-worker/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 15000,
    include: [
      "apps/*/test/**/*.test.{ts,tsx}",
      "packages/*/test/**/*.test.{ts,tsx}",
      "services/*/test/**/*.test.{ts,tsx}",
      "tests/**/*.test.ts",
    ],
  },
});
