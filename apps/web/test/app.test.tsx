import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";

describe("web shell placeholder", () => {
  it("renders the Chartheart shell heading and placeholder copy", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain("<h1>Chartheart</h1>");
    expect(html).toContain("workspace shell placeholder");
  });
});
