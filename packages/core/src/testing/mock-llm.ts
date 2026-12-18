/**
 * Test helpers around the AI SDK mock model: scripted turn-by-turn responses and a fake
 * `LlmRouter`. Imports `ai/test`, so only use from tests / headless harnesses.
 */
import { MockLanguageModelV4 } from 'ai/test';
import type { ConnectionTestResult, LlmRouter, ModelCapabilities, ModelInfo, ProviderPreset } from '../contracts/llm';
import type { ModelBinding } from '../contracts/settings';

/** Options the AI SDK passes to `doStream` (LanguageModelV4CallOptions). */
export type LanguageModelV4CallOptions = Parameters<MockLanguageModelV4['doStream']>[0];
type LanguageModelV4StreamPart = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;

export interface ScriptedToolCall { name: string; input: unknown; id?: string }

export type ScriptStep =
  | { text?: string; toolCalls?: ScriptedToolCall[]; usage?: { input: number; output: number } }
  | { error: unknown }
  /** Never finishes until the call is aborted (for stop-during-stream tests). Emits `text` first. */
  | { hang: true; text?: string }
  | ((call: LanguageModelV4CallOptions, index: number) => ScriptStep | Promise<ScriptStep>);

export type ScriptedModel = MockLanguageModelV4 & {
  /** Number of doStream calls so far. */
  readonly callCount: number;
};

function usageOf(input: number, output: number) {
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

let callSeq = 0;

function chunksFor(step: { text?: string; toolCalls?: ScriptedToolCall[]; usage?: { input: number; output: number } }): LanguageModelV4StreamPart[] {
  const parts: LanguageModelV4StreamPart[] = [{ type: 'stream-start', warnings: [] }];
  if (step.text) {
    parts.push({ type: 'text-start', id: 't1' });
    // two deltas so streaming is observable
    const mid = Math.ceil(step.text.length / 2);
    parts.push({ type: 'text-delta', id: 't1', delta: step.text.slice(0, mid) });
    if (mid < step.text.length) parts.push({ type: 'text-delta', id: 't1', delta: step.text.slice(mid) });
    parts.push({ type: 'text-end', id: 't1' });
  }
  for (const tc of step.toolCalls ?? []) {
    parts.push({ type: 'tool-call', toolCallId: tc.id ?? `call-${++callSeq}`, toolName: tc.name, input: JSON.stringify(tc.input ?? {}) });
  }
  const u = step.usage ?? { input: 100, output: 20 };
  parts.push({
    type: 'finish',
    finishReason: { unified: step.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined },
    usage: usageOf(u.input, u.output),
  } as LanguageModelV4StreamPart);
  return parts;
}

function abortError(): Error {
  const e = new Error('The operation was aborted.');
  e.name = 'AbortError';
  return e;
}

/**
 * A mock model that answers each `doStream` call with the next scripted step. When the script is
 * exhausted, `fallback` (default: a plain "OK" text reply) is used.
 */
export function scriptedModel(steps: ScriptStep[], opts: { modelId?: string; provider?: string; fallback?: ScriptStep } = {}): ScriptedModel {
  let index = 0;
  const next = async (call: LanguageModelV4CallOptions) => {
    const i = index++;
    let step: ScriptStep = steps[i] ?? opts.fallback ?? { text: 'OK' };
    while (typeof step === 'function') step = await step(call, i);
    return step;
  };
  const model = new MockLanguageModelV4({
    provider: opts.provider ?? 'mock',
    modelId: opts.modelId ?? 'scripted',
    // generateText path (e.g. the vision description call)
    doGenerate: async (call) => {
      const step = await next(call);
      if ('error' in step) throw step.error;
      if ('hang' in step) throw new Error('hang steps are only supported with streaming');
      const u = step.usage ?? { input: 100, output: 20 };
      const content: Array<{ type: 'text'; text: string } | { type: 'tool-call'; toolCallId: string; toolName: string; input: string }> = [];
      if (step.text) content.push({ type: 'text', text: step.text });
      for (const tc of step.toolCalls ?? []) content.push({ type: 'tool-call', toolCallId: tc.id ?? `call-${++callSeq}`, toolName: tc.name, input: JSON.stringify(tc.input ?? {}) });
      return { content, finishReason: { unified: step.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined }, usage: usageOf(u.input, u.output), warnings: [] };
    },
    doStream: async (call) => {
      const step = await next(call);
      if ('error' in step) throw step.error;
      if ('hang' in step) {
        const signal = call.abortSignal;
        const hangText = step.text;
        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            if (hangText) {
              controller.enqueue({ type: 'text-start', id: 't1' });
              controller.enqueue({ type: 'text-delta', id: 't1', delta: hangText });
            }
            const onAbort = () => { try { controller.error(abortError()); } catch { /* closed */ } };
            if (signal?.aborted) onAbort();
            else signal?.addEventListener('abort', onAbort, { once: true });
          },
        });
        return { stream };
      }
      const parts = chunksFor(step);
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  });
  Object.defineProperty(model, 'callCount', { get: () => index });
  return model as ScriptedModel;
}

// ───────────────────────────── prompt inspection ─────────────────────────────

type AnyPart = { type: string; text?: string; mediaType?: string; output?: { type: string; value?: unknown } };

/** All text sent in a call (system, user, assistant, tool results), one entry per part. */
export function promptTexts(call: LanguageModelV4CallOptions): string[] {
  const out: string[] = [];
  for (const m of call.prompt) {
    if (typeof m.content === 'string') { out.push(m.content); continue; }
    for (const p of m.content as AnyPart[]) {
      if (p.type === 'text' && typeof p.text === 'string') out.push(p.text);
      if (p.type === 'tool-result' && p.output) {
        const v = p.output.value;
        out.push(typeof v === 'string' ? v : JSON.stringify(v));
      }
    }
  }
  return out;
}

/** Number of image parts in a call's prompt. */
export function promptImageCount(call: LanguageModelV4CallOptions): number {
  let n = 0;
  for (const m of call.prompt) {
    if (typeof m.content === 'string') continue;
    for (const p of m.content as AnyPart[]) if (p.type === 'file' && (p.mediaType ?? '').startsWith('image')) n++;
  }
  return n;
}

/** Names of the tools offered in a call. */
export function offeredTools(call: LanguageModelV4CallOptions): string[] {
  return (call.tools ?? []).map((t) => ('name' in t ? t.name : '')).filter(Boolean);
}

// ───────────────────────────── fake router ─────────────────────────────

export interface FakeRouterOptions {
  /** binding.model → AI SDK model (e.g. a scriptedModel). */
  models: Record<string, unknown>;
  capabilities?: Record<string, Partial<ModelCapabilities>>;
  /** binding.model → USD per 1M tokens. */
  pricing?: Record<string, { input: number; output: number }>;
}

export type FakeRouter = LlmRouter & { readonly requested: ModelBinding[] };

export function createFakeRouter(o: FakeRouterOptions): FakeRouter {
  const requested: ModelBinding[] = [];
  return {
    requested,
    presets(): ProviderPreset[] { return []; },
    async listModels(): Promise<ModelInfo[]> { return []; },
    async testConnection(): Promise<ConnectionTestResult> { return { ok: true }; },
    async languageModel(binding) {
      requested.push(binding);
      const m = o.models[binding.model];
      if (!m) throw new Error(`Unknown model ${binding.model}`);
      return m;
    },
    async capabilities(binding) { return o.capabilities?.[binding.model] ?? { tools: true }; },
    estimateCost(binding, usage) {
      const p = o.pricing?.[binding.model];
      if (!p) return undefined;
      return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
    },
  };
}
