/**
 * Builds AI SDK language models from a `ProviderConfig`. Dedicated `@ai-sdk/*` packages are used where
 * one is installed; `@ai-sdk/openai-compatible` serves everything else (any base URL speaking the
 * OpenAI chat-completions dialect).
 */
import type { LanguageModel } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createAzure } from '@ai-sdk/azure';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { FetchLike } from '../contracts/platform';
import type { ProviderConfig } from '../contracts/settings';
import { LlmError } from './errors';
import { getPreset } from './presets';
import { resolveBaseUrl } from './discovery';

export type ModelFactory = (modelId: string) => LanguageModel;

interface Ctx {
  cfg: ProviderConfig;
  apiKey: string | undefined;
  fetch: FetchLike;
  /** Resolved base URL (config override or preset default). */
  baseUrl: string | undefined;
  /** True when the user overrode the preset base URL (proxy, gateway, self-hosted clone). */
  customBase: boolean;
}

const headersOf = (c: Ctx) => (c.cfg.headers && Object.keys(c.cfg.headers).length > 0 ? c.cfg.headers : undefined);
const x = (c: Ctx, k: string): string | undefined => {
  const v = c.cfg.extra?.[k]?.trim();
  return v ? v : undefined;
};

/** Ollama / LM Studio users often paste the bare host; their OpenAI route lives under /v1. */
function withV1IfBareHost(kind: string, url: string | undefined): string | undefined {
  if (!url || (kind !== 'ollama' && kind !== 'lmstudio')) return url;
  try {
    const u = new URL(url);
    if (u.pathname === '/' || u.pathname === '') return `${url.replace(/\/+$/, '')}/v1`;
  } catch {
    // leave invalid URLs to fail later with a clear network error
  }
  return url;
}

type Builder = (c: Ctx) => ModelFactory;

/** Kinds with a dedicated AI SDK package. Everything else goes through `openaiCompatible`. */
const DEDICATED: Partial<Record<string, Builder>> = {
  openai: (c) => {
    const p = createOpenAI({
      apiKey: c.apiKey,
      baseURL: c.baseUrl,
      headers: headersOf(c),
      fetch: c.fetch,
      organization: x(c, 'organization'),
      project: x(c, 'project'),
    });
    // Responses API on api.openai.com (default of the SDK); Chat Completions behind custom gateways,
    // which almost never implement /responses. `extra.api` forces either.
    const api = x(c, 'api') ?? (c.customBase ? 'chat' : 'responses');
    return (id) => (api === 'chat' ? p.chat(id) : p.responses(id));
  },
  anthropic: (c) => {
    const p = createAnthropic({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  google: (c) => {
    const p = createGoogleGenerativeAI({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  deepseek: (c) => {
    const p = createDeepSeek({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  mistral: (c) => {
    const p = createMistral({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  xai: (c) => {
    const p = createXai({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  groq: (c) => {
    const p = createGroq({ apiKey: c.apiKey, baseURL: c.baseUrl, headers: headersOf(c), fetch: c.fetch });
    return (id) => p(id);
  },
  openrouter: (c) => {
    const p = createOpenRouter({
      apiKey: c.apiKey,
      baseURL: c.baseUrl,
      headers: headersOf(c),
      fetch: c.fetch,
      compatibility: c.customBase ? 'compatible' : 'strict',
    });
    return (id) => p.chat(id);
  },
  'azure-openai': (c) => {
    const resourceName = x(c, 'resourceName');
    if (!resourceName && !c.baseUrl) {
      throw new LlmError({
        code: 'invalid-config',
        providerId: c.cfg.id,
        providerLabel: c.cfg.label,
        message: `${c.cfg.label}: set the Azure resource name (or a base URL) in the provider settings. The model field is the deployment name.`,
      });
    }
    const p = createAzure({
      apiKey: c.apiKey,
      resourceName: c.baseUrl ? undefined : resourceName,
      baseURL: c.baseUrl,
      apiVersion: x(c, 'apiVersion'),
      useDeploymentBasedUrls: x(c, 'useDeploymentBasedUrls') === 'true',
      headers: headersOf(c),
      fetch: c.fetch,
    });
    const api = x(c, 'api') ?? 'responses';
    return (id) => (api === 'chat' ? p.chat(id) : p.responses(id));
  },
};

function openaiCompatible(c: Ctx): ModelFactory {
  if (!c.baseUrl) {
    throw new LlmError({
      code: 'invalid-config',
      providerId: c.cfg.id,
      providerLabel: c.cfg.label,
      message: `${c.cfg.label}: a base URL is required (for example https://my-server:8000/v1).`,
    });
  }
  const p = createOpenAICompatible({
    name: c.cfg.kind === 'openai-compatible' ? 'openai-compatible' : c.cfg.kind,
    baseURL: withV1IfBareHost(c.cfg.kind, c.baseUrl) as string,
    apiKey: c.apiKey,
    headers: headersOf(c),
    fetch: c.fetch,
    includeUsage: true,
  });
  return (id) => p.chatModel(id);
}

/**
 * Throws a user-presentable `LlmError` when the kind cannot serve chat, otherwise returns a factory.
 * `apiKey` must already be resolved from secrets.
 */
export function assertChatCapable(cfg: ProviderConfig): void {
  const preset = getPreset(cfg.kind);
  const label = cfg.label || preset?.label || cfg.id;
  if (preset?.unavailable) {
    throw new LlmError({ code: 'unsupported-provider', providerId: cfg.id, providerLabel: label, message: preset.unavailable });
  }
  if (preset && !preset.roles.some((r) => r === 'orchestrator' || r === 'vision' || r === 'fast')) {
    throw new LlmError({
      code: 'not-a-chat-provider',
      providerId: cfg.id,
      providerLabel: label,
      message: `${label} (${preset.label}) is a speech provider and cannot be used as a chat model. Pick it for the speech-to-text / text-to-speech roles instead.`,
    });
  }
}

export function createModelFactory(cfg: ProviderConfig, apiKey: string | undefined, f: FetchLike): ModelFactory {
  assertChatCapable(cfg);
  const preset = getPreset(cfg.kind);
  const label = cfg.label || preset?.label || cfg.id;
  const baseUrl = resolveBaseUrl(cfg);
  const presetBase = preset?.defaultBaseUrl?.replace(/\/+$/, '');
  // Dedicated SDKs insist on a key (they would read process.env, absent in a webview): a keyless
  // self-hosted gateway gets a placeholder.
  const key = apiKey ?? (DEDICATED[cfg.kind] ? 'not-needed' : undefined);
  const ctx: Ctx = { cfg: { ...cfg, label }, apiKey: key, fetch: f, baseUrl, customBase: !!baseUrl && baseUrl !== presetBase };
  const build = DEDICATED[cfg.kind] ?? openaiCompatible;
  return build(ctx);
}
