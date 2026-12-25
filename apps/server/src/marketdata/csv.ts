/** Minimal deterministic CSV parser for official macro text feeds. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  const normalized = text.replace(/^\uFEFF/, "");
  for (const rawLine of normalized.split(/\r?\n/)) {
    if (rawLine.trim().length === 0) {
      continue;
    }
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let index = 0; index < rawLine.length; index += 1) {
      const char = rawLine[index];
      if (char === '"') {
        if (inQuotes && rawLine[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (char === "," && !inQuotes) {
        cells.push(current.trim());
        current = "";
        continue;
      }
      current += char ?? "";
    }
    cells.push(current.trim());
    rows.push(cells);
  }
  return rows;
}
