/**
 * Cost estimation. Discovered pricing (OpenRouter, Together…) always wins; the static table below is a
 * tiny, possibly outdated fallback for the most common models. Unknown → `undefined`, never a guess.
 * Local engines (Ollama, LM Studio, on-device) cost nothing.
 */
import type { ProviderKind } from '../contracts/settings';

export interface Pricing {
  /** USD per 1M input tokens. */
  input?: number;
  /** USD per 1M output tokens. */
  output?: number;
}

/**
 * Longest matching prefix wins. Keys are lower-case model ids without vendor prefix.
 * USD per 1M tokens. Keep it tiny: users can override through `createLlmRouter({ pricing })`.
 */
export const STATIC_PRICING: Record<string, Pricing> = {
  // OpenAI, standard tier, text tokens (developers.openai.com/api/docs/pricing, checked Dec 2026).
  'gpt-6.3-astra': { input: 8, output: 40 },
  'gpt-6.2-astra': { input: 8, output: 40 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.1-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-astra': { input: 10, output: 50 },
  'gpt-6-sol': { input: 2, output: 10 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-5.6-sol': { input: 5, output: 30 },
  'gpt-5.6-terra': { input: 2, output: 12 },
  'gpt-5.6-luna': { input: 0.2, output: 1.2 },
  'gpt-5.5-pro': { input: 30, output: 180 },
  'gpt-5.5': { input: 5, output: 30 },
  'gpt-5.4-pro': { input: 30, output: 180 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25 },
  'gpt-5.4': { input: 2.5, output: 15 },
  'gpt-5.2-pro': { input: 21, output: 168 },
  'gpt-5.2': { input: 1.75, output: 14 },
  'gpt-5.1': { input: 1.25, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'claude-opus-4-5': { input: 5, output: 25 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-pro': { input: 1.25, output: 10 },
  'deepseek-chat': { input: 0.28, output: 0.42 },
};

const FREE_KINDS: ReadonlySet<ProviderKind> = new Set<ProviderKind>(['ollama', 'lmstudio', 'local']);

export function isFreeKind(kind: ProviderKind): boolean {
  return FREE_KINDS.has(kind);
}

/** Strips an OpenRouter-style "vendor/" prefix and a ":tag" suffix. */
function normalize(modelId: string): string {
  const id = modelId.toLowerCase();
  const slash = id.lastIndexOf('/');
  return slash >= 0 ? id.slice(slash + 1) : id;
}

const VARIANT_RE = /pro|codex|search|healthcare|audio|realtime|transcribe|tts|mini|nano|luna|terra|sol|astra|image|embed|chat|deep-research/i;

export function lookupStaticPricing(modelId: string, table: Record<string, Pricing> = STATIC_PRICING): Pricing | undefined {
  const id = normalize(modelId);
  let best: string | undefined;
  for (const key of Object.keys(table)) {
    const k = key.toLowerCase();
    // A longer id only inherits a price when the extra part is a version/date, not a different
    // variant ("gpt-5.4-pro" must not be priced as "gpt-5.4"): unknown stays unknown.
    if (id === k || (id.startsWith(k) && !VARIANT_RE.test(id.slice(k.length)))) {
      if (best === undefined || k.length > best.length) best = k;
    }
  }
  return best === undefined ? undefined : table[Object.keys(table).find((k) => k.toLowerCase() === best) as string];
}

/** USD for one call. `undefined` when either rate is unknown (a partial cost would be misleading). */
export function computeCost(pricing: Pricing | undefined, usage: { inputTokens: number; outputTokens: number }): number | undefined {
  if (!pricing || pricing.input === undefined || pricing.output === undefined) return undefined;
  return (usage.inputTokens * pricing.input + usage.outputTokens * pricing.output) / 1_000_000;
}
