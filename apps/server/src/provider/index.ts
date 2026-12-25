import type { ProviderId } from "@chartheart/shared";
import { deepseekAdapter, openAiCompatibleAdapter } from "./ai.js";
import { alpacaAdapter } from "./alpaca.js";
import { beaAdapter } from "./bea.js";
import { blsAdapter } from "./bls.js";
import { coinbaseAdapter } from "./coinbase.js";
import { deribitAdapter } from "./deribit.js";
import { fearGreedAdapter } from "./fear-greed.js";
import { fedH10Adapter } from "./fed-h10.js";
import { rssAdapter } from "./rss.js";
import { treasuryAdapter } from "./treasury.js";
import type { ProviderAdapter } from "./types.js";

export type {
  ProviderAdapter,
  ProviderAdapterConnectionInput,
  ProviderAdapterFailure,
  ProviderAdapterParseResult,
  ProviderAdapterRequest,
  ProviderConnectionTestResult,
} from "./types.js";
export {
  failureResult,
  runAdapterConnectionTest,
  successResult,
} from "./types.js";

const ADAPTERS: Readonly<
  Partial<Record<ProviderId, ProviderAdapter<unknown>>>
> = {
  coinbase: coinbaseAdapter,
  alpaca: alpacaAdapter,
  treasury: treasuryAdapter,
  fed_h10: fedH10Adapter,
  bls: blsAdapter,
  bea: beaAdapter,
  rss: rssAdapter,
  fear_greed: fearGreedAdapter,
  deribit: deribitAdapter,
  deepseek: deepseekAdapter,
  openai_compatible: openAiCompatibleAdapter,
};

export function providerAdapterFor(
  provider: ProviderId,
): ProviderAdapter<unknown> | null {
  return ADAPTERS[provider] ?? null;
}
