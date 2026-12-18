import { anthropicProvider } from "./providers/anthropic.ts";
import { geminiProvider } from "./providers/gemini.ts";
import type { Provider, Usage } from "./types.ts";

export type ProviderId = "gemini" | "anthropic";
export interface ModelInfo {
  id: string;
  name: string;
  provider: ProviderId;
  /** USD per 1M tokens. Checked against the providers' price lists on 2026-12-18. */
  price: { input: number; output: number; cached: number };
  /** Rates for prompts above `above` input tokens, where the provider has them. */
  longPrompt?: { above: number; input: number; output: number; cached: number };
}

// The first model is the default: Flash-Lite, because it answers fastest.
// Gemini 3.8 Flash doubles in price on 2027-01-01.
export const MODELS: ModelInfo[] = [
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite", provider: "gemini", price: { input: 0.3, output: 2.5, cached: 0.03 } },
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", provider: "gemini", price: { input: 0.75, output: 3.75, cached: 0.075 } },
  {
    id: "claude-haiku-5-5", name: "Claude Haiku 5.5", provider: "anthropic",
    price: { input: 0.1, output: 0.5, cached: 0.01 },
    longPrompt: { above: 100_000, input: 0.5, output: 2.5, cached: 0.05 },
  },
];

export const PROVIDERS: Record<ProviderId, Provider> = { gemini: geminiProvider, anthropic: anthropicProvider };

/** Cost of one request. `inputTokens` excludes cached tokens. */
export function costUsd(model: ModelInfo, u: Usage): number {
  const long = model.longPrompt && u.inputTokens + u.cachedTokens > model.longPrompt.above;
  const p = long ? model.longPrompt! : model.price;
  return (u.inputTokens * p.input + u.cachedTokens * p.cached + u.outputTokens * p.output) / 1e6;
}
