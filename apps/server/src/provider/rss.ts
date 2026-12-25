import {
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const OFFICIAL_RSS_FEED_URL =
  "https://www.federalreserve.gov/feeds/press_all.xml";

export interface RssNewsItem {
  readonly title: string;
  readonly link: string;
  readonly publishedAt: string | null;
}

export interface RssProbeData {
  readonly source: "rss";
  readonly feedUrl: string;
  readonly items: readonly RssNewsItem[];
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
};

function decodeXmlEntities(value: string): string {
  let result = "";
  let index = 0;
  while (index < value.length) {
    const amp = value.indexOf("&", index);
    if (amp === -1) {
      result += value.slice(index);
      break;
    }
    result += value.slice(index, amp);
    const semicolon = value.indexOf(";", amp + 1);
    if (semicolon === -1) {
      result += value.slice(amp);
      break;
    }
    const entity = value.slice(amp + 1, semicolon);
    const replacement = XML_ENTITIES[entity];
    result += replacement ?? value.slice(amp, semicolon + 1);
    index = semicolon + 1;
  }
  return result;
}

function cleanText(value: string): string {
  const withoutCdata = value.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1");
  return decodeXmlEntities(withoutCdata.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tagName: string): string | null {
  const pattern = new RegExp(
    `<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`,
    "i",
  );
  const match = pattern.exec(block);
  return match?.[1] === undefined ? null : cleanText(match[1]);
}

function extractAtomLink(block: string): string | null {
  const pattern = /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i;
  const match = pattern.exec(block);
  return match?.[1] === undefined ? null : decodeXmlEntities(match[1].trim());
}

function normalizeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function normalizePublishedAt(raw: string | null): string | null {
  if (raw === null || raw.length === 0) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function collectBlocks(xml: string, tagName: "item" | "entry"): string[] {
  const pattern = new RegExp(
    `<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`,
    "gi",
  );
  const blocks: string[] = [];
  for (const match of xml.matchAll(pattern)) {
    const block = match[1];
    if (block !== undefined) {
      blocks.push(block);
    }
  }
  return blocks;
}

export function parseOfficialRssFeed(xml: string): readonly RssNewsItem[] | null {
  if (!/<(?:rss|feed)\b/i.test(xml)) {
    return null;
  }
  const itemBlocks = collectBlocks(xml, "item");
  const blocks = itemBlocks.length > 0 ? itemBlocks : collectBlocks(xml, "entry");
  if (blocks.length === 0) {
    return null;
  }
  const items: RssNewsItem[] = [];
  for (const block of blocks.slice(0, 50)) {
    const title = extractTag(block, "title");
    const linkRaw = extractTag(block, "link") ?? extractAtomLink(block);
    if (title === null || title.length === 0 || linkRaw === null) {
      continue;
    }
    const link = normalizeHttpUrl(linkRaw);
    if (link === null) {
      continue;
    }
    const publishedRaw =
      extractTag(block, "pubDate") ??
      extractTag(block, "published") ??
      extractTag(block, "updated");
    items.push({
      title: title.slice(0, 240),
      link: link.slice(0, 2_048),
      publishedAt: normalizePublishedAt(publishedRaw),
    });
  }
  return items.length > 0 ? items : null;
}

export const rssAdapter: ProviderAdapter<RssProbeData> = {
  provider: "rss",
  buildConnectionTestRequest() {
    return {
      request: {
        url: OFFICIAL_RSS_FEED_URL,
        method: "GET",
        headers: {
          accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
        },
        responseFormat: "text",
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<RssProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (typeof response.body !== "string") {
      return { ok: false, result: invalidResponseResult() };
    }
    const items = parseOfficialRssFeed(response.body);
    if (items === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: { source: "rss", feedUrl: OFFICIAL_RSS_FEED_URL, items },
    };
  },
};
