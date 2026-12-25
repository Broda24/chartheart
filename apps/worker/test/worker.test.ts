import { describe, expect, it } from "vitest";
import { describeWorker } from "@chartheart/worker";

describe("worker placeholder", () => {
  it("describes the placeholder worker service", () => {
    expect(describeWorker()).toEqual({
      service: "worker",
      status: "placeholder",
    });
  });
});
