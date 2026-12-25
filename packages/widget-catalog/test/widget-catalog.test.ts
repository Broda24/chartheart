import { describe, expect, it } from "vitest";
import {
  WIDGET_CATALOG_SCHEMA_VERSION,
  listRegisteredWidgets,
} from "@chartheart/widget-catalog";

describe("widget catalog placeholder", () => {
  it("starts with the versioned empty registry", () => {
    const widgets = listRegisteredWidgets();

    expect(WIDGET_CATALOG_SCHEMA_VERSION).toBe(1);
    expect(widgets).toEqual([]);
    expect(Object.isFrozen(widgets)).toBe(true);
  });
});
