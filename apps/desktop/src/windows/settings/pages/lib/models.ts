/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { inferCapabilities, lookupStaticPricing, type ModelBinding, type ModelInfo, type ProviderConfig } from '@opendive/core';
import { useSettings } from '@/settings/store';
import { fmtUsd } from '@/i18n/format';
import { errMessage } from './shell';
import { useServices } from './services';

export type ListSource = 'live' | 'cache' | 'suggested' | 'local';

export interface ProviderModels {
  models: ModelInfo[];
  source: ListSource | null;
  /** Why live discovery failed (when `source` is `suggested`) or why listing threw. */
  error: string | null;
  loading: boolean;
  refresh: () => void;
}

/** Live model discovery for one provider (router cache applies; `refresh` bypasses it). */
export function useProviderModels(provider: ProviderConfig | undefined): ProviderModels {
  const services = useServices();
  const [state, setState] = useState<Omit<ProviderModels, 'refresh'>>({ models: [], source: null, error: null, loading: false });
  const [tick, setTick] = useState(0);
  const [forced, setForced] = useState(false);
  const key = provider
    ? [provider.id, provider.kind, provider.baseUrl ?? '', provider.apiKeyRef ?? '', provider.enabled, JSON.stringify(provider.extra ?? {})].join('|')
    : '';

  useEffect(() => {
    if (!provider || !services) return;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    const run = async () => {
      if (provider.kind === 'local') {
        const local = await services.platform.audio.localModels();
        const models: ModelInfo[] = local
          .filter((m) => m.kind === 'stt' || m.kind === 'tts')
          .map((m) => ({
            id: m.id,
            label: `${m.label}${m.installed ? '' : ' (not downloaded)'}`,
            providerId: provider.id,
            capabilities: { stt: m.kind === 'stt', tts: m.kind === 'tts' },
          }));
        return { models, source: 'local' as const, error: null };
      }
      const r = await services.router.listModelsDetailed(provider, { refresh: forced });
      return { models: r.models, source: r.source, error: r.error?.message ?? null };
    };
    run()
      .then((r) => alive && setState({ ...r, loading: false }))
      .catch((e) => alive && setState({ models: [], source: null, error: errMessage(e), loading: false }));
    return () => {
      alive = false;
    };
    // `key` summarises every provider field that changes discovery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, services, tick]);

  const refresh = useCallback(() => {
    setForced(true);
    setTick((t) => t + 1);
  }, []);
  return { ...state, refresh };
}

/** Models of every enabled provider (what role presets pick from). Failures just yield fewer models. */
export async function discoverAllModels(
  services: { platform: { audio: { localModels(): Promise<Array<{ id: string; kind: string; label: string; installed: boolean }>> } }; router: { listModelsDetailed(p: ProviderConfig): Promise<{ models: ModelInfo[] }> } },
  providers: ProviderConfig[],
): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  await Promise.all(
    providers
      .filter((p) => p.enabled)
      .map(async (p) => {
        try {
          if (p.kind === 'local') {
            const local = await services.platform.audio.localModels();
            for (const m of local) {
              if (m.kind === 'stt' || m.kind === 'tts') out.push({ id: m.id, label: m.label, providerId: p.id, capabilities: { stt: m.kind === 'stt', tts: m.kind === 'tts' } });
            }
          } else {
            out.push(...(await services.router.listModelsDetailed(p)).models);
          }
        } catch {
          /* provider unreachable: preset falls back to suggestions */
        }
      }),
  );
  return out;
}

export interface ResolvedModel {
  info?: ModelInfo;
  capabilities: ModelInfo['capabilities'];
  pricing?: ModelInfo['pricing'];
  provider?: ProviderConfig;
}

/** Capabilities and pricing of a binding: discovered when listed, else name heuristics / static table. */
export function useResolvedModel(binding: Pick<ModelBinding, 'providerId' | 'model'> | null | undefined): ResolvedModel {
  const provider = useSettings((s) => s.settings.providers.find((p) => p.id === binding?.providerId));
  const { models } = useProviderModels(binding ? provider : undefined);
  return useMemo(() => {
    if (!binding) return { capabilities: {} };
    const info = models.find((m) => m.id === binding.model);
    const caps = { ...inferCapabilities(binding.model), ...(info?.capabilities ?? {}) };
    const pricing = info?.pricing ?? lookupStaticPricing(binding.model);
    return { info, capabilities: caps, pricing, provider };
  }, [binding, models, provider]);
}

/** Price as a short string, `null` when unknown. USD per 1M tokens (input / output). */
export function formatPricing(p: ModelInfo['pricing'] | undefined): string | null {
  if (!p || (p.input === undefined && p.output === undefined)) return null;
  const f = (n: number | undefined) => (n === undefined ? '?' : fmtUsd(n, n < 10 ? 2 : 1));
  return `${f(p.input)} / ${f(p.output)}`;
}
