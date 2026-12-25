import { buildServer } from "./index.js";

const port = Number.parseInt(process.env.CHARTHEART_PORT ?? "3000", 10);
const app = buildServer();

try {
  await app.listen({ host: "0.0.0.0", port });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
