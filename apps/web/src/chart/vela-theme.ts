import { createTheme } from "@luxalgo/vela";
import type { ChartTheme } from "./chart-theme";

const CHART_FONT =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

const THEMES = {
  dark: createTheme({
    base: "dark",
    radius: "sm",
    font: CHART_FONT,
    colors: {
      background: "#131722",
      text: "#d1d4dc",
      grid: "#1e222d",
      border: "#2a2e39",
      up: "#26a69a",
      down: "#f26b68",
      accent: "#2962ff",
    },
  }),
  light: createTheme({
    base: "light",
    radius: "sm",
    font: CHART_FONT,
    colors: {
      background: "#ffffff",
      text: "#1e222d",
      grid: "#f0f3fa",
      border: "#d1d4dc",
      up: "#077564",
      down: "#bf2435",
      accent: "#2962ff",
    },
  }),
} as const;

export function chartheartVelaTheme(theme: ChartTheme): (typeof THEMES)[ChartTheme] {
  return THEMES[theme];
}
