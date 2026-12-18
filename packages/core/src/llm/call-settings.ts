/**
 * Generation options derived from a `ModelBinding` and the model's capabilities, ready to be spread
 * into `streamText` / `generateText`:
 *
 *   streamText({ model, messages, tools, ...callSettings(binding, caps) })
 *
 * Reasoning effort uses the provider-agnostic top-level `reasoning` option of AI SDK 7: every provider
 * package maps it to its own wire format (OpenAI `reasoning_effort`, Anthropic thinking budget/effort,
 * Google thinking level, DeepSeek/xAI/Groq/Mistral efforts, OpenAI-compatible `reasoning_effort`).
 * Provider-specific `providerOptions` are only emitted where the generic option is not honoured
 * (OpenRouter, which has its own `reasoning` request object).
 */
import type { ModelCapabilities } from '../contracts/llm';
import type { ModelBinding, ProviderKind, ReasoningEffort } from '../contracts/settings';

export type SdkReasoning = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface CallSettings {
  temperature?: number;
  maxOutputTokens?: number;
  /** Top-level AI SDK 7 reasoning level. Absent = provider default / model does not reason. */
  reasoning?: SdkReasoning;
  providerOptions?: Record<string, Record<string, string | number | boolean | null | Record<string, string | number | boolean | null>>>;
}

export interface CallSettingsOptions {
  /** Provider kind of the binding; enables provider-specific `providerOptions` where needed. */
  kind?: ProviderKind;
}

/**
 * - `temperature` is passed through, except when the model is reasoning with effort ≠ none: reasoning
 *   models either reject it (OpenAI o-series/gpt-5, Anthropic with thinking) or ignore it.
 * - `reasoning` is sent when the model is known to reason, or when capabilities are unknown and the user
 *   explicitly chose an effort. It is never sent to a model known not to reason (it would 400 on OpenAI).
 */
export function callSettings(binding: ModelBinding, caps?: Partial<ModelCapabilities>, opts: CallSettingsOptions = {}): CallSettings {
  const out: CallSettings = {};
  const effort: ReasoningEffort | undefined = binding.reasoningEffort;
  const reasons = caps?.reasoning;
  const sendReasoning = effort !== undefined && reasons !== false;
  const reasoningActive = sendReasoning && effort !== 'none';

  if (binding.maxOutputTokens !== undefined && binding.maxOutputTokens > 0) out.maxOutputTokens = Math.floor(binding.maxOutputTokens);
  if (binding.temperature !== undefined && !(reasoningActive && reasons !== undefined)) out.temperature = binding.temperature;

  if (opts.kind === 'openai') {
    // Privacy: the Responses API keeps every request (screenshots included) for 30 days unless
    // `store` is false. OpenDive replays the full context on each call, so nothing needs storing; the
    // SDK then asks for encrypted reasoning items itself.
    out.providerOptions = { openai: { store: false } };
  }

  if (sendReasoning && effort) {
    out.reasoning = effort;
    if (opts.kind === 'openrouter') {
      // OpenRouter's unified request field; the generic option is not mapped by its provider.
      out.providerOptions = { openrouter: { reasoning: effort === 'none' ? { enabled: false } : { effort } } };
      delete out.reasoning;
    }
  }
  return out;
}
