/**
 * Provider fallback (V1): a `LanguageModel` that retries a failed call on the next binding.
 *
 *   const model = withFallback(router, primaryBinding, [backup1, backup2]);
 *   streamText({ model, ... })   // transparent for the agent loop
 *
 * - Works for `generateText` (any failure) and `streamText` (failure before the first content part:
 *   HTTP errors, connection errors, or an error part ahead of any output). Once output has started
 *   flowing to the caller, a mid-stream error is surfaced as is: replaying would duplicate text.
 * - A binding that failed is skipped for `cooldownMs` so a tool loop does not pay a failing round
 *   trip on every step.
 * - Policy: see `shouldFallback` in errors.ts (user cancellation and 400-class request errors never fall back).
 */
import type { LanguageModel } from 'ai';
import type { ModelBinding } from '../contracts/settings';
import { classifyError, LlmError, shouldFallback as defaultShouldFallback } from './errors';

type V4Model = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type CallOptions = Parameters<V4Model['doGenerate']>[0];
type GenerateResult = Awaited<ReturnType<V4Model['doGenerate']>>;
type StreamResult = Awaited<ReturnType<V4Model['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

export interface FallbackEvent {
  from: ModelBinding;
  to: ModelBinding;
  error: LlmError;
}

export interface FallbackOptions {
  /** Decides whether an error is worth trying the next binding for. Default: `shouldFallback`. */
  shouldFallback?: (error: unknown) => boolean;
  onFallback?: (e: FallbackEvent) => void;
  /** Skip a failed binding for this long. Default 30 s. 0 disables. */
  cooldownMs?: number;
  now?: () => number;
}

export interface ModelSource {
  languageModel(binding: ModelBinding): Promise<LanguageModel>;
}

const NON_CONTENT = new Set(['stream-start', 'response-metadata', 'raw']);

export function withFallback(source: ModelSource, primary: ModelBinding, fallbacks: ModelBinding[], opts: FallbackOptions = {}): LanguageModel {
  const chain = [primary, ...fallbacks];
  const policy = opts.shouldFallback ?? defaultShouldFallback;
  const cooldown = opts.cooldownMs ?? 30_000;
  const now = opts.now ?? (() => Date.now());
  const deadUntil = new Map<number, number>();

  async function resolve(b: ModelBinding): Promise<V4Model> {
    const m = await source.languageModel(b);
    if (typeof m === 'string' || (m as { specificationVersion?: string }).specificationVersion !== 'v4') {
      throw new LlmError({ code: 'invalid-config', providerId: b.providerId, message: `Model "${b.model}" from "${b.providerId}" is not an AI SDK v4 language model.` });
    }
    return m as V4Model;
  }

  /** Indices to try, skipping cooled-down ones; if all are cooled down, try everything in order. */
  function order(): number[] {
    const t = now();
    const live = chain.map((_, i) => i).filter((i) => (deadUntil.get(i) ?? 0) <= t);
    return live.length > 0 ? live : chain.map((_, i) => i);
  }

  function fail(i: number, e: unknown, next: number | undefined): void {
    if (cooldown > 0) deadUntil.set(i, now() + cooldown);
    if (next !== undefined) {
      opts.onFallback?.({ from: chain[i] as ModelBinding, to: chain[next] as ModelBinding, error: classifyError(e, { providerId: (chain[i] as ModelBinding).providerId, model: (chain[i] as ModelBinding).model }) });
    }
  }

  async function attempt<T>(run: (m: V4Model, i: number) => Promise<T>): Promise<T> {
    const idx = order();
    let lastError: unknown;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k] as number;
      const next = idx[k + 1];
      try {
        const model = await resolve(chain[i] as ModelBinding);
        return await run(model, i);
      } catch (e) {
        lastError = e;
        if (next === undefined || !policy(e)) throw e;
        fail(i, e, next);
      }
    }
    throw lastError;
  }

  const wrapper: V4Model = {
    specificationVersion: 'v4',
    provider: 'opendive-fallback',
    modelId: primary.model,
    // Never advertise native URL support: the SDK downloads and inlines media, which every candidate accepts.
    supportedUrls: {},

    doGenerate(options: CallOptions): PromiseLike<GenerateResult> {
      return attempt((m) => Promise.resolve(m.doGenerate(options)));
    },

    doStream(options: CallOptions): PromiseLike<StreamResult> {
      const idx = order();
      const run = async (): Promise<StreamResult> => {
        let lastError: unknown;
        for (let k = 0; k < idx.length; k++) {
          const i = idx[k] as number;
          const next = idx[k + 1];
          let reader: ReadableStreamDefaultReader<StreamPart> | undefined;
          try {
            const model = await resolve(chain[i] as ModelBinding);
            const result = await model.doStream(options);
            reader = result.stream.getReader();
            const buffered: StreamPart[] = [];
            let early: unknown;
            // Peek until the first content part (or end): enough to catch errors that arrive as stream parts.
            for (;;) {
              const r = await reader.read();
              if (r.done) break;
              buffered.push(r.value);
              const t = (r.value as { type: string }).type;
              if (t === 'error') {
                early = (r.value as { error?: unknown }).error ?? new Error('stream error');
                break;
              }
              if (!NON_CONTENT.has(t)) break;
            }
            if (early !== undefined && next !== undefined && policy(early)) {
              await reader.cancel().catch(() => undefined);
              fail(i, early, next);
              lastError = early;
              continue;
            }
            const rd = reader;
            const replay = new ReadableStream<StreamPart>({
              async pull(controller) {
                const part = buffered.shift();
                if (part !== undefined) return void controller.enqueue(part);
                const r = await rd.read();
                if (r.done) controller.close();
                else controller.enqueue(r.value);
              },
              cancel: (reason) => rd.cancel(reason),
            });
            return { ...result, stream: replay };
          } catch (e) {
            lastError = e;
            await reader?.cancel().catch(() => undefined);
            if (next === undefined || !policy(e)) throw e;
            fail(i, e, next);
          }
        }
        throw lastError;
      };
      return run();
    },
  };
  return wrapper;
}
