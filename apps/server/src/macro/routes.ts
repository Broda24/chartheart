import type { FastifyInstance } from "fastify";
import { MACRO_REGIME_PATH, NEWS_CALENDAR_PATH } from "@chartheart/shared";
import type { MacroRegimeService } from "./service.js";

export interface MacroRoutesOptions {
  readonly service: MacroRegimeService;
}

export function registerMacroRoutes(
  app: FastifyInstance,
  options: MacroRoutesOptions,
): void {
  app.get(MACRO_REGIME_PATH, async (_request, reply) => {
    const snapshot = await options.service.getSnapshot();
    return reply.code(200).send(snapshot);
  });

  app.get(NEWS_CALENDAR_PATH, async (_request, reply) => {
    const calendar = await options.service.getNewsCalendar();
    return reply.code(200).send(calendar);
  });
}
