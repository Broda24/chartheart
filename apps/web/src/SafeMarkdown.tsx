import {
  createElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { MAX_DAILY_BRIEF_MARKDOWN_CHARS } from "@chartheart/shared/daily-brief";

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:"]);
const CITATION_REF_PATTERN = /^\[(C[1-9][0-9]?)\]/;

export function sanitizeMarkdownLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2_048) {
    return null;
  }
  for (const character of trimmed) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    !SAFE_LINK_PROTOCOLS.has(url.protocol) ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return null;
  }
  return url.toString();
}

function findClosing(
  text: string,
  marker: string,
  start: number,
): number {
  return text.indexOf(marker, start);
}

function findLinkClosingParen(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (character === "\n") {
      return -1;
    }
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      if (depth === 0) {
        return index;
      }
      depth -= 1;
    }
  }
  return -1;
}

function parseInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = "";
  let index = 0;
  let key = 0;

  const flush = (): void => {
    if (buffer.length > 0) {
      nodes.push(buffer);
      buffer = "";
    }
  };
  const push = (node: ReactNode): void => {
    flush();
    nodes.push(node);
    key += 1;
  };

  const pushText = (value: string): void => {
    buffer += value;
  };

  while (index < text.length) {
    const char = text[index] ?? "";
    const rest = text.slice(index);

    if (char === "\\" && index + 1 < text.length) {
      pushText(text[index + 1] ?? "");
      index += 2;
      continue;
    }

    if (char === "`") {
      const end = findClosing(text, "`", index + 1);
      if (end > index + 1) {
        const content = text.slice(index + 1, end);
        push(
          <code key={`${keyPrefix}-code-${String(key)}`}>{content}</code>,
        );
        index = end + 1;
        continue;
      }
    }

    if (char === "!" && text[index + 1] === "[") {
      const labelEnd = text.indexOf("](", index + 2);
      if (labelEnd !== -1) {
        const urlEnd = findLinkClosingParen(text, labelEnd + 2);
        if (urlEnd !== -1) {
          const alt = text.slice(index + 2, labelEnd);
          pushText(alt);
          index = urlEnd + 1;
          continue;
        }
      }
    }

    if (char === "[") {
      const citationMatch = CITATION_REF_PATTERN.exec(rest);
      if (citationMatch !== null) {
        const id = citationMatch[1] ?? "";
        push(
          <span
            key={`${keyPrefix}-cite-${id}`}
            className="brief-citation-ref"
            data-citation-id={id}
          >
            [{id}]
          </span>,
        );
        index += citationMatch[0].length;
        continue;
      }
      const labelEnd = text.indexOf("](", index + 1);
      if (labelEnd !== -1) {
        const urlEnd = findLinkClosingParen(text, labelEnd + 2);
        if (urlEnd !== -1) {
          const label = text.slice(index + 1, labelEnd);
          const rawUrl = text.slice(labelEnd + 2, urlEnd);
          const safeUrl = sanitizeMarkdownLinkUrl(rawUrl);
          if (safeUrl !== null) {
            push(
              <a
                key={`${keyPrefix}-link-${String(key)}`}
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {parseInline(label, `${keyPrefix}-linktext-${String(key)}`)}
              </a>,
            );
          } else {
            pushText(label);
          }
          index = urlEnd + 1;
          continue;
        }
      }
    }

    if (rest.startsWith("**") || rest.startsWith("__")) {
      const marker = rest.slice(0, 2);
      const end = findClosing(text, marker, index + 2);
      if (end > index + 2) {
        const content = text.slice(index + 2, end);
        push(
          <strong key={`${keyPrefix}-strong-${String(key)}`}>
            {parseInline(content, `${keyPrefix}-strong-${String(key)}`)}
          </strong>,
        );
        index = end + 2;
        continue;
      }
    }
    if (rest.startsWith("~~")) {
      const end = findClosing(text, "~~", index + 2);
      if (end > index + 2) {
        const content = text.slice(index + 2, end);
        push(
          <del key={`${keyPrefix}-del-${String(key)}`}>
            {parseInline(content, `${keyPrefix}-del-${String(key)}`)}
          </del>,
        );
        index = end + 2;
        continue;
      }
    }
    if (char === "*" || char === "_") {
      const marker = char;
      if (text[index + 1] !== marker) {
        const end = findClosing(text, marker, index + 1);
        if (end > index + 1 && !/\s/.test(text[index + 1] ?? " ")) {
          const content = text.slice(index + 1, end);
          push(
            <em key={`${keyPrefix}-em-${String(key)}`}>
              {parseInline(content, `${keyPrefix}-em-${String(key)}`)}
            </em>,
          );
          index = end + 1;
          continue;
        }
      }
    }

    pushText(char);
    index += 1;
  }
  flush();
  return nodes;
}

type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly string[];
    }
  | { readonly kind: "code"; readonly text: string }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "rule" };

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) {
    return null;
  }
  const withoutOuter = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells = withoutOuter
    .replaceAll("\\|", "\u0000")
    .split("|")
    .map((cell) => cell.replaceAll("\u0000", "|").trim());
  return cells.length > 0 ? cells : null;
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  if (cells === null) {
    return false;
  }
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell))
  );
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (line.trim().length === 0) {
    return true;
  }
  if (/^(#{1,6})\s+/.test(line)) {
    return true;
  }
  if (/^\s*(```|~~~)/.test(line)) {
    return true;
  }
  if (/^\s*>\s?/.test(line)) {
    return true;
  }
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
    return true;
  }
  if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
    return true;
  }
  if (splitTableRow(line) !== null && isTableSeparator(lines[index + 1] ?? "")) {
    return true;
  }
  return false;
}

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.slice(0, MAX_DAILY_BRIEF_MARKDOWN_CHARS).split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }
    const fence = /^\s*(```|~~~)\s*[\w-]*\s*$/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (current.trim().startsWith(marker)) {
          index += 1;
          break;
        }
        codeLines.push(current);
        index += 1;
      }
      blocks.push({ kind: "code", text: codeLines.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading !== null) {
      const level = Math.min(6, (heading[1] ?? "#").length + 1);
      blocks.push({
        kind: "heading",
        level,
        text: heading[2] ?? "",
      });
      index += 1;
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ kind: "rule" });
      index += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? "")) {
        quoteLines.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push({ kind: "quote", text: quoteLines.join(" ") });
      continue;
    }
    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (unordered !== null) {
      const items: string[] = [];
      while (index < lines.length) {
        const item = /^\s*[-*+]\s+(.*)$/.exec(lines[index] ?? "");
        if (item === null) {
          break;
        }
        items.push(item[1] ?? "");
        index += 1;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered !== null) {
      const items: string[] = [];
      while (index < lines.length) {
        const item = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index] ?? "");
        if (item === null) {
          break;
        }
        items.push(item[1] ?? "");
        index += 1;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }
    if (splitTableRow(line) !== null && isTableSeparator(lines[index + 1] ?? "")) {
      const headers = splitTableRow(line) ?? [];
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (current.trim().length === 0 || !current.includes("|")) {
          break;
        }
        const cells = splitTableRow(current);
        if (cells === null) {
          break;
        }
        rows.push(cells);
        index += 1;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }
    const paragraphLines: string[] = [line.trim()];
    index += 1;
    while (index < lines.length && !isBlockStart(lines, index)) {
      paragraphLines.push((lines[index] ?? "").trim());
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraphLines.join(" ") });
  }
  return blocks;
}

export function SafeMarkdown({
  markdown,
}: {
  readonly markdown: string;
}): ReactElement {
  const blocks = parseMarkdownBlocks(markdown);
  const children: ReactNode[] = blocks.map((block, blockIndex) => {
    const prefix = `md-${String(blockIndex)}`;
    switch (block.kind) {
      case "heading": {
        const tags = ["h2", "h3", "h4", "h5", "h6"] as const;
        const tag = tags[Math.min(tags.length - 1, Math.max(0, block.level - 2))] ?? "h4";
        return createElement(
          tag,
          { key: prefix },
          parseInline(block.text, prefix),
        );
      }
      case "paragraph":
        return <p key={prefix}>{parseInline(block.text, prefix)}</p>;
      case "list":
        return block.ordered ? (
          <ol key={prefix}>
            {block.items.map((item, itemIndex) => (
              <li key={`${prefix}-${String(itemIndex)}`}>
                {parseInline(item, `${prefix}-${String(itemIndex)}`)}
              </li>
            ))}
          </ol>
        ) : (
          <ul key={prefix}>
            {block.items.map((item, itemIndex) => (
              <li key={`${prefix}-${String(itemIndex)}`}>
                {parseInline(item, `${prefix}-${String(itemIndex)}`)}
              </li>
            ))}
          </ul>
        );
      case "code":
        return (
          <pre key={prefix} className="brief-code">
            <code>{block.text}</code>
          </pre>
        );
      case "table":
        return (
          <div key={prefix} className="brief-table-wrap">
            <table>
              <thead>
                <tr>
                  {block.headers.map((cell, cellIndex) => (
                    <th key={`${prefix}-h-${String(cellIndex)}`} scope="col">
                      {parseInline(cell, `${prefix}-h-${String(cellIndex)}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${prefix}-r-${String(rowIndex)}`}>
                    {row.map((cell, cellIndex) => (
                      <td
                        key={`${prefix}-r-${String(rowIndex)}-${String(cellIndex)}`}
                      >
                        {parseInline(
                          cell,
                          `${prefix}-r-${String(rowIndex)}-${String(cellIndex)}`,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "quote":
        return (
          <blockquote key={prefix}>
            <p>{parseInline(block.text, prefix)}</p>
          </blockquote>
        );
      case "rule":
        return <hr key={prefix} />;
    }
  });
  return <div className="brief-markdown">{children}</div>;
}
