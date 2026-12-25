import { ApiError } from "./api";

export async function refreshIfUnauthenticated(
  error: unknown,
  onRefreshSession: (() => Promise<void>) | undefined,
): Promise<boolean> {
  if (
    error instanceof ApiError &&
    error.code === "unauthenticated" &&
    onRefreshSession !== undefined
  ) {
    await onRefreshSession();
    return true;
  }
  return false;
}

export function describeMarketError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") {
      return "Cannot reach the Chartheart API. Check that the app service and Postgres are running, then retry.";
    }
    return error.message;
  }
  return fallback;
}
