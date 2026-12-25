const DRAWING_TYPE_LABELS: Readonly<Record<string, string>> = {
  trendline: "Trend line",
  hline: "Horizontal line",
  vline: "Vertical line",
  ray: "Ray",
  extendedline: "Extended line",
  hray: "Horizontal ray",
  crossline: "Cross line",
  infoline: "Info line",
  trendangle: "Trend angle",
  box: "Rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  polyline: "Polyline",
  freehand: "Brush",
  highlighter: "Highlighter",
  circle: "Circle",
  arrow: "Arrow",
  fibretracement: "Fibonacci retracement",
  fibextension: "Fib extension",
  text: "Text",
  note: "Note",
  callout: "Callout",
  comment: "Comment",
  pricenote: "Price note",
  pricelabel: "Price label",
  signpost: "Signpost",
  position: "Position",
  datepricerange: "Date & price range",
};

export function drawingTypeLabel(type: string): string {
  return DRAWING_TYPE_LABELS[type] ?? type;
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function normalizeHexColor(value: string, fallback = "#2962ff"): string {
  const trimmed = value.trim();
  if (isHexColor(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return `#${trimmed.slice(1, 7).toLowerCase()}`;
  }
  return fallback;
}

export function normalizeLineWidth(value: number): number {
  if (!Number.isFinite(value)) {
    return 2;
  }
  return Math.min(12, Math.max(1, Math.round(value)));
}

export function nextMagnetMode(
  mode: "off" | "weak" | "strong",
): "off" | "weak" | "strong" {
  switch (mode) {
    case "off":
      return "weak";
    case "weak":
      return "strong";
    case "strong":
      return "off";
  }
}

export function slugifyIdentifier(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "item";
}
