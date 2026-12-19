/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useMemo, useState } from 'react';
import { Brain, Eye, List, Loader2, RefreshCw, Search, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  defaultModelFor, getPreset, lookupStaticPricing, profileModel, rankForRole, roleFit, type FitReason, type ModelCapabilities, type ProviderConfig, type RoleFit,
} from '@opendive/core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { formatPricing, useProviderModels, useResolvedModel } from '../lib/models';
import { SelectControl } from './fields';

export type PickerRole = 'orchestrator' | 'vision' | 'fast' | 'realtime' | 'stt' | 'tts';
export interface PickedModel {
  providerId: string;
  model: string;
}

const NONE = '__none__';

export function CapabilityBadges({ caps, showMissing = false }: { caps: Partial<ModelCapabilities>; showMissing?: boolean }) {
  const { t } = useTranslation('settingsPages');
  const items: Array<{ key: 'vision' | 'tools' | 'reasoning'; icon: typeof Eye }> = [
    { key: 'vision', icon: Eye },
    { key: 'tools', icon: Wrench },
    { key: 'reasoning', icon: Brain },
  ];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {items.map(({ key, icon: Icon }) => {
        if (caps[key] === true) {
          return (
            <Badge key={key} variant="secondary" className="gap-1 text-2xs" title={t(`models.cap.${key}Hint`)}>
              <Icon className="size-3" /> {t(`models.cap.${key}`)}
            </Badge>
          );
        }
        if (showMissing && caps[key] === false && key !== 'reasoning') {
          return (
            <Badge key={key} variant="outline" className="gap-1 text-2xs text-warn line-through">
              <Icon className="size-3" /> {t(`models.cap.${key}`)}
            </Badge>
          );
        }
        return null;
      })}
    </span>
  );
}

/** Short translated reason (recommended because…, not compatible because…). */
export function ReasonText({ reasons }: { reasons: readonly FitReason[] }) {
  const { t } = useTranslation('settingsPages');
  if (!reasons.length) return null;
  return <span className="text-2xs text-dim">{reasons.map((r) => t(`models.reason.${r}`)).join(' · ')}</span>;
}

const FIT_SECTIONS: Array<{ fit: RoleFit; label: string }> = [
  { fit: 'recommended', label: 'models.fit.recommended' },
  { fit: 'compatible', label: 'models.fit.compatible' },
  { fit: 'unknown', label: 'models.fit.unknown' },
  { fit: 'incompatible', label: 'models.fit.incompatible' },
];

function BrowseDialog({
  open,
  onOpenChange,
  provider,
  role,
  current,
  onPick,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  provider: ProviderConfig;
  role: PickerRole;
  current: string;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation('settingsPages');
  const { models, source, error, loading, refresh } = useProviderModels(open ? provider : undefined);
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);

  const ranked = useMemo(() => rankForRole(role, models, provider.kind), [models, role, provider.kind]);
  const hidden = ranked.filter((r) => r.fit === 'incompatible').length;
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return ranked
      .filter((r) => showAll || r.fit !== 'incompatible')
      .filter((r) => !needle || r.model.id.toLowerCase().includes(needle) || r.model.label.toLowerCase().includes(needle));
  }, [ranked, q, showAll]);

  const MAX = 200;
  const shown = filtered.slice(0, MAX);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('models.browseTitle', { provider: provider.label })}</DialogTitle>
          <DialogDescription>{t('models.browseHint')}</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-dim" />
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('models.search')} aria-label={t('models.search')} className="ps-8" />
          </div>
          <Button type="button" variant="outline" size="icon" onClick={refresh} aria-label={t('models.refresh')} title={t('models.refresh')}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        </div>
        {source === 'suggested' && (
          <p className="text-xs text-warn">{error ? t('models.suggestedBecause', { error }) : t('models.suggestedOnly')}</p>
        )}
        {error && source !== 'suggested' && <p className="text-xs text-danger">{error}</p>}
        <ul className="od-scroll max-h-80 space-y-0.5 overflow-y-auto rounded-md border border-line p-1" aria-label={t('models.listLabel')}>
          {filtered.length === 0 && !loading && <li className="px-2 py-3 text-sm text-dim">{t('models.none')}</li>}
          {FIT_SECTIONS.map(({ fit, label }) => {
            const group = shown.filter((r) => r.fit === fit);
            if (!group.length) return null;
            return (
              <li key={fit} aria-label={t(label)}>
                <div className={cn('px-2 pb-0.5 pt-2 text-2xs font-medium uppercase tracking-wide', fit === 'recommended' ? 'text-brand' : fit === 'incompatible' ? 'text-danger' : 'text-dim')}>{t(label)}</div>
                <ul>
                  {group.map(({ model: m, reasons }) => {
                    const price = formatPricing(m.pricing ?? lookupStaticPricing(m.id));
                    return (
                      <li key={m.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onPick(m.id);
                            onOpenChange(false);
                          }}
                          className={cn('flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-start hover:bg-surface-2', m.id === current && 'bg-brand-soft', fit === 'incompatible' && 'opacity-70')}
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-mono text-xs">{m.id}</span>
                            {m.label !== m.id && <span className="block truncate text-2xs text-dim">{m.label}</span>}
                            <ReasonText reasons={reasons} />
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <CapabilityBadges caps={m.capabilities} />
                            {price && (
                              <span className="text-2xs tabular-nums text-dim" title={t('models.priceHint')}>
                                {price}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
        {filtered.length > MAX && <p className="text-xs text-dim">{t('models.truncated', { count: MAX })}</p>}
        <label className="flex items-center gap-2 text-xs text-dim">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> {t('models.showAll', { count: hidden })}
        </label>
        <p className="text-2xs text-dim">{t('models.customIdHint')}</p>
      </DialogContent>
    </Dialog>
  );
}

/** Provider + model picker: live discovery with search, free-text id always possible. */
export function ModelPicker({
  role,
  value,
  onChange,
  nullLabel,
  ariaPrefix,
}: {
  role: PickerRole;
  value: PickedModel | null;
  onChange: (v: PickedModel | null) => void;
  /** Offers a "no model" entry (e.g. "same as orchestrator"). */
  nullLabel?: string;
  ariaPrefix: string;
}) {
  const { t } = useTranslation('settingsPages');
  const providers = useSettings((s) => s.settings.providers);
  const [providerId, setProviderId] = useState(value?.providerId ?? '');
  const [browse, setBrowse] = useState(false);
  const [modelText, setModelText] = useState(value?.model ?? '');

  useEffect(() => {
    setModelText(value?.model ?? '');
  }, [value?.model, value?.providerId]);

  useEffect(() => {
    if (value) setProviderId(value.providerId);
    else if (nullLabel !== undefined) setProviderId('');
  }, [value, nullLabel]);

  const usable = providers.filter((p) => (p.enabled || p.id === value?.providerId) && (getPreset(p.kind)?.roles ?? []).includes(role));
  const provider = providers.find((p) => p.id === providerId);
  const resolved = useResolvedModel(value);

  const chooseProvider = (id: string) => {
    if (id === NONE) {
      setProviderId('');
      onChange(null);
      return;
    }
    setProviderId(id);
    const p = providers.find((x) => x.id === id);
    const suggestion = p ? defaultModelFor(p, role === 'vision' ? 'orchestrator' : role) : undefined;
    if (suggestion) onChange({ providerId: id, model: suggestion });
    else if (value && value.providerId !== id) onChange(null);
  };

  const options = [
    ...(nullLabel !== undefined ? [{ value: NONE, label: nullLabel }] : []),
    ...usable.map((p) => ({ value: p.id, label: p.label })),
    ...(value && !usable.some((p) => p.id === value.providerId) ? [{ value: value.providerId, label: value.providerId }] : []),
  ];

  const price = formatPricing(resolved.pricing);
  const fit = value && provider ? roleFit(role, profileModel(value.model, provider.kind, resolved.info?.capabilities)) : null;
  const fix = fit?.fit === 'incompatible' && provider ? defaultModelFor(provider, role === 'vision' ? 'orchestrator' : role) : undefined;

  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <SelectControl
          value={providerId || (nullLabel !== undefined && !value ? NONE : '')}
          options={options}
          onChange={chooseProvider}
          placeholder={usable.length ? t('models.pickProvider') : t('models.noProviders')}
          ariaLabel={`${ariaPrefix} - ${t('models.provider')}`}
          className="min-w-56"
        />
        {provider && (
          <>
            <Input
              value={modelText}
              placeholder={t('models.modelIdPlaceholder')}
              aria-label={`${ariaPrefix} - ${t('models.modelId')}`}
              spellCheck={false}
              className="h-8 w-64 font-mono text-xs"
              onChange={(e) => {
                setModelText(e.target.value);
                const m = e.target.value.trim();
                if (m) onChange({ providerId: provider.id, model: m });
              }}
            />
            <Button type="button" variant="outline" size="sm" onClick={() => setBrowse(true)} aria-label={`${ariaPrefix} - ${t('models.browse')}`}>
              <List /> {t('models.browse')}
            </Button>
          </>
        )}
      </div>
      {value && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-dim">
          <CapabilityBadges caps={resolved.capabilities} showMissing={role === 'orchestrator' || role === 'vision'} />
          {price ? <span title={t('models.priceHint')}>{t('models.price', { price })}</span> : provider && getPreset(provider.kind)?.local ? <span>{t('models.free')}</span> : <span>{t('models.priceUnknown')}</span>}
          {resolved.info?.contextWindow && <span>{t('models.context', { n: Math.round(resolved.info.contextWindow / 1000) })}</span>}
          {fit && fit.fit !== 'incompatible' && fit.reasons.length > 0 && <ReasonText reasons={fit.reasons} />}
        </div>
      )}
      {value && fit?.fit === 'incompatible' && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-soft px-2.5 py-1.5 text-xs text-danger">
          <span>{t('models.incompatibleInline', { model: value.model, reason: t(`models.reason.${fit.reasons[0] ?? 'not-chat'}`) })}</span>
          {fix && fix !== value.model && provider && (
            <Button type="button" size="xs" variant="outline" onClick={() => onChange({ providerId: provider.id, model: fix })}>
              {t('models.useRecommended', { model: fix })}
            </Button>
          )}
        </div>
      )}
      {provider && (
        <BrowseDialog open={browse} onOpenChange={setBrowse} provider={provider} role={role} current={value?.model ?? ''} onPick={(id) => onChange({ providerId: provider.id, model: id })} />
      )}
    </div>
  );
}
