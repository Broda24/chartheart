import { ApiError, requestJson } from "./api";
import {
  parseMarketSnapshotResponse,
  parseTopMoversResponse,
  parseWatchlistResponse,
  type MarketSnapshotResponse,
  type TopMoversResponse,
  type WatchlistResponse,
} from "./market-sections";

function invalidResponse(message: string): ApiError {
  return new ApiError(0, "invalid_response", message);
}

export async function fetchMarketSnapshot(): Promise<MarketSnapshotResponse> {
  const body = await requestJson("/api/market/snapshot", { method: "GET" });
  const parsed = parseMarketSnapshotResponse(body);
  if (parsed === null) {
    throw invalidResponse(
      "The Chartheart API returned an unexpected market snapshot response.",
    );
  }
  return parsed;
}

export async function fetchWatchlist(): Promise<WatchlistResponse> {
  const body = await requestJson("/api/market/watchlist", { method: "GET" });
  const parsed = parseWatchlistResponse(body);
  if (parsed === null) {
    throw invalidResponse(
      "The Chartheart API returned an unexpected watchlist response.",
    );
  }
  return parsed;
}

export async function addWatchlistSymbol(
  symbol: string,
  csrfToken: string,
): Promise<WatchlistResponse> {
  const body = await requestJson("/api/market/watchlist", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify({ symbol }),
  });
  const parsed = parseWatchlistResponse(body);
  if (parsed === null) {
    throw invalidResponse(
      "The Chartheart API returned an unexpected watchlist response.",
    );
  }
  return parsed;
}

export async function removeWatchlistSymbol(
  symbol: string,
  csrfToken: string,
): Promise<WatchlistResponse> {
  const body = await requestJson(
    `/api/market/watchlist/${encodeURIComponent(symbol)}`,
    {
      method: "DELETE",
      headers: { "x-csrf-token": csrfToken },
    },
  );
  const parsed = parseWatchlistResponse(body);
  if (parsed === null) {
    throw invalidResponse(
      "The Chartheart API returned an unexpected watchlist response.",
    );
  }
  return parsed;
}

export async function fetchTopMovers(): Promise<TopMoversResponse> {
  const body = await requestJson("/api/market/movers", { method: "GET" });
  const parsed = parseTopMoversResponse(body);
  if (parsed === null) {
    throw invalidResponse(
      "The Chartheart API returned an unexpected Top Movers response.",
    );
  }
  return parsed;
}
