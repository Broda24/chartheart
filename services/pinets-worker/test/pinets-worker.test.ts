import { describe, expect, it } from "vitest";
import { getPineWorkerStatus } from "@chartheart/pinets-worker";

describe("optional Pine worker placeholder", () => {
  it("stays optional and disabled by default", () => {
    expect(getPineWorkerStatus()).toEqual({
      service: "pinets-worker",
      optional: true,
      enabledByDefault: false,
    });
  });
});
