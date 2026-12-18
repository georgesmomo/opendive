/**
 * LLM routing contract. The router turns a settings binding into a Vercel AI SDK model object.
 * The agent core never imports a provider package directly: it asks the router.
 */
import type { ModelBinding, ProviderConfig, ProviderKind } from './settings';

export interface ModelCapabilities {
  /** Accepts images in input. */
  vision: boolean;
  /** Supports tool / function calling. */
  tools: boolean;
  reasoning: boolean;
  /** Usable as speech-to-speech realtime model. */
  realtime: boolean;
  stt: boolean;
  tts: boolean;
  /**
   * Answers chat / tool-calling requests (false for realtime, speech, image, embedding models).
   * Optional and additive: older code never sets it.
   */
  chat?: boolean;
}

export interface ModelInfo {
  id: string;
  label: string;
  providerId: string;
  /** Best effort: from the provider API when it says so, else from name heuristics; `unknown` flags stay undefined. */
  capabilities: Partial<ModelCapabilities>;
  contextWindow?: number;
  /** USD per 1M tokens, when known. */
  pricing?: { input?: number; output?: number };
}

export interface ProviderPreset {
  kind: ProviderKind;
  label: string;
  /** Default base URL; user-editable for self-hosted / compatible endpoints. */
  defaultBaseUrl?: string;
  needsApiKey: boolean;
  /** Where the user creates a key. */
  keyUrl?: string;
  /** What this provider can be used for in the role pickers. */
  roles: Array<'orchestrator' | 'vision' | 'fast' | 'realtime' | 'stt' | 'tts'>;
  /** Shown when the model list cannot be fetched. */
  suggestedModels?: Partial<Record<'orchestrator' | 'vision' | 'fast' | 'realtime' | 'stt' | 'tts', string[]>>;
  local?: boolean;
  /**
   * Set when the kind is known but cannot be used yet (e.g. "not implemented yet"); the UI should
   * grey it out and show this text. Additive field owned by the llm module.
   */
  unavailable?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs?: number;
  /** Models discovered, when listing works. */
  models?: number;
  /** Human-readable cause on failure (bad key, unreachable host, CORS, …). */
  error?: string;
}

export interface LlmRouter {
  presets(): ProviderPreset[];
  /** Live model discovery (GET /models or equivalent), cached; falls back to suggestedModels. */
  listModels(provider: ProviderConfig): Promise<ModelInfo[]>;
  testConnection(provider: ProviderConfig): Promise<ConnectionTestResult>;
  /**
   * Returns an AI SDK `LanguageModel` for the binding. Typed as unknown here to keep the contract
   * free of SDK types; implementation narrows it.
   */
  languageModel(binding: ModelBinding): Promise<unknown>;
  capabilities(binding: ModelBinding): Promise<Partial<ModelCapabilities>>;
  /** Cost estimate in USD for a call, undefined when pricing is unknown. */
  estimateCost(binding: ModelBinding, usage: { inputTokens: number; outputTokens: number }): number | undefined;
}
