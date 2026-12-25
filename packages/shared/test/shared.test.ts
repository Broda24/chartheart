import { describe, expect, it } from "vitest";
import { APP_NAME, SERVICE_IDS, isServiceId } from "@chartheart/shared";

describe("shared service contracts", () => {
  it("exposes the application name and known service ids", () => {
    expect(APP_NAME).toBe("Chartheart");
    expect(SERVICE_IDS).toEqual(["web", "server", "worker", "pinets-worker"]);
  });

  it("accepts known service ids and rejects unknown ones", () => {
    expect(isServiceId("server")).toBe(true);
    expect(isServiceId("billing")).toBe(false);
  });
});
