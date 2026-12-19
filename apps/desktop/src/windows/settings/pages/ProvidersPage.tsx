import { useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getPreset, type ProviderConfig, type ProviderPreset } from '@opendive/core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { ApiKeyField, KeyValueEditor, SecretBackendNote, TestPanel, useSecretBackend } from './components/provider-parts';
import { TextRow } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { PresetGrid } from './components/PresetGrid';
import { useProviderModels } from './lib/models';
import { addProvider, applyProviderDefaults, patchProvider, removeProviderAndBindings } from './lib/providerActions';
import { createProvider, extraKeysFor, isSpeechOnly, removeApiKey } from './lib/providers';
import { useServices } from './lib/services';

export function isValidBaseUrl(v: string): boolean {
  if (!v.trim()) return true;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * A base URL on this machine or the local network (a relay or proxy the user runs, which may hold
 * the real key itself). Any other address of a provider that needs a key still needs one.
 */
export function isLocalBaseUrl(v: string | undefined): boolean {
  if (!v?.trim()) return false;
  try {
    const h = new URL(v.trim()).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h === '::1' ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    );
  } catch {
    return false;
  }
}

function ModelCount({ provider }: { provider: ProviderConfig }) {
  const { t } = useTranslation('settingsPages');
  const { models, source, loading, error, refresh } = useProviderModels(provider.enabled ? provider : undefined);
  return (
    <Row label={t('providers.models')} hint={error && source === 'suggested' ? t('models.suggestedBecause', { error }) : source ? t(`providers.source.${source}`) : undefined}>
      <span className="text-sm tabular-nums" data-testid={`model-count-${provider.id}`}>
        {loading ? <Loader2 className="size-4 animate-spin" /> : t('providers.modelCount', { count: models.length })}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={loading || !provider.enabled}>
        <RefreshCw /> {t('models.refresh')}
      </Button>
    </Row>
  );
}

function ProviderCard({ provider, defaultOpen }: { provider: ProviderConfig; defaultOpen?: boolean }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [open, setOpen] = useState(!!defaultOpen);
  const [confirming, setConfirming] = useState(false);
  const preset = getPreset(provider.kind);
  const needsKey = preset?.needsApiKey ?? false;
  const speech = isSpeechOnly(provider.kind);
  const isLocalEngine = provider.kind === 'local';
  const extraKeys = extraKeysFor(provider.kind);
  const bindings = useSettings((s) => {
    const r = s.settings.roles;
    return [r.orchestrator, r.vision, r.fast, r.realtime, r.stt, r.tts].filter((b) => b?.providerId === provider.id).length;
  });

  const remove = async () => {
    if (services) await removeApiKey(services.platform.secrets, provider).catch(() => undefined);
    removeProviderAndBindings(provider.id);
  };

  return (
    <Section className={cn(!provider.enabled && 'opacity-80')}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-start"
          aria-expanded={open}
          aria-label={t('providers.toggleDetails', { name: provider.label })}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDown className="size-4 shrink-0 text-dim" /> : <ChevronRight className="size-4 shrink-0 text-dim rtl:-scale-x-100" />}
          <span className="truncate text-sm font-medium">{provider.label}</span>
          {(preset?.label ?? provider.kind) !== provider.label && (
            <Badge variant="outline" className="text-2xs">
              {preset?.label ?? provider.kind}
            </Badge>
          )}
          {needsKey && !provider.apiKeyRef && provider.enabled && <Badge className="bg-warn-soft text-2xs text-warn">{t('providers.noKey')}</Badge>}
        </button>
        <Switch checked={provider.enabled} onCheckedChange={(v) => patchProvider(provider.id, { enabled: v })} aria-label={t('providers.enabledLabel', { name: provider.label })} />
      </div>
      {open && (
        <>
          <TextRow label={t('providers.label')} value={provider.label} validate={(v) => (v.trim() ? null : t('providers.labelRequired'))} onCommit={(v) => patchProvider(provider.id, { label: v })} />
          <Row label={t('providers.id')} hint={t('providers.idHint')}>
            <code className="rounded bg-surface-2 px-2 py-1 text-xs">{provider.id}</code>
          </Row>
          {!isLocalEngine && (
            <TextRow
              label={t('providers.baseUrl')}
              hint={preset?.defaultBaseUrl ? t('providers.baseUrlDefault', { url: preset.defaultBaseUrl }) : t('providers.baseUrlRequired')}
              value={provider.baseUrl ?? ''}
              mono
              placeholder={preset?.defaultBaseUrl ?? 'https://host/v1'}
              validate={(v) => (isValidBaseUrl(v) ? null : t('providers.baseUrlInvalid'))}
              onCommit={(v) => patchProvider(provider.id, { baseUrl: v.trim() })}
            />
          )}
          {!isLocalEngine && (
            <Row label={t('providers.apiKey')} hint={needsKey ? t('providers.keyRequired') : t('providers.keyOptional')} stacked>
              <div className="w-full space-y-1.5">
                <ApiKeyField provider={provider} />
                <SecretBackendNote />
              </div>
            </Row>
          )}
          {!isLocalEngine && (
            <Row label={t('providers.extra')} hint={t('providers.extraHint')} stacked>
              <KeyValueEditor
                ariaLabel={t('providers.extra')}
                value={provider.extra}
                suggestedKeys={extraKeys}
                keyPlaceholder={extraKeys[0] ?? t('providers.name')}
                valuePlaceholder={t('providers.value')}
                onChange={(extra) => patchProvider(provider.id, { extra })}
              />
            </Row>
          )}
          {!isLocalEngine && (
            <Row label={t('providers.headers')} hint={t('providers.headersHint')} stacked>
              <KeyValueEditor
                ariaLabel={t('providers.headers')}
                value={provider.headers}
                keyPlaceholder="X-Header"
                valuePlaceholder={t('providers.value')}
                onChange={(headers) => patchProvider(provider.id, { headers })}
              />
            </Row>
          )}
          {!speech && <ModelCount provider={provider} />}
          <Row label={t('providers.test')} hint={speech ? t('providers.speechNoTest') : undefined} stacked>
            {!speech ? (
              <TestPanel
                provider={provider}
                onResult={(r) => {
                  // With the key validated, replace default picks the account does not have.
                  if (r.ok && services) void services.router.listModelsDetailed(provider).then((l) => l.source !== 'suggested' && applyProviderDefaults(provider, l.models)).catch(() => undefined);
                }}
              />
            ) :<span className="text-xs text-dim">{t('providers.speechNoTest')}</span>}
          </Row>
          <Row label={t('providers.remove')} hint={bindings > 0 ? t('providers.removeBound', { count: bindings }) : t('providers.removeHint')}>
            {confirming ? (
              <>
                <Button type="button" variant="destructive" size="sm" onClick={() => void remove()}>
                  <Trash2 /> {t('providers.confirmRemove')}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                  {t('common.cancel')}
                </Button>
              </>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
                <Trash2 /> {t('providers.remove')}
              </Button>
            )}
          </Row>
        </>
      )}
    </Section>
  );
}

export function ProvidersPage() {
  const { t } = useTranslation('settingsPages');
  const providers = useSettings((s) => s.settings.providers);
  const services = useServices();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const secretBackend = useSecretBackend();

  const pick = (preset: ProviderPreset) => {
    const p = createProvider(preset, providers);
    addProvider(p);
    // Empty or unusable roles get this provider's recommended models (nothing that works is replaced).
    applyProviderDefaults(p);
    setOpenId(p.id);
    setAdding(false);
  };

  return (
    <Page>
      <PageHeader
        title={t('providers.title')}
        description={t('providers.description')}
        actions={
          <Button type="button" size="sm" onClick={() => setAdding(true)} disabled={!services}>
            <Plus /> {t('providers.add')}
          </Button>
        }
      />
      <Notice tone={secretBackend === 'file' ? 'warn' : 'info'} title={t('providers.privacyTitle')}>
        {t('providers.privacy')} {secretBackend === 'keychain' ? t('providers.keyStoredKeychain') : secretBackend === 'file' ? t('providers.keyStoredFile') : ''}
      </Notice>
      {providers.length === 0 && (
        <Section>
          <div className="space-y-3 px-4 py-8 text-center">
            <p className="text-sm text-dim">{t('providers.empty')}</p>
            <Button type="button" onClick={() => setAdding(true)} disabled={!services}>
              <Plus /> {t('providers.add')}
            </Button>
          </div>
        </Section>
      )}
      {providers.map((p) => (
        <ProviderCard key={p.id} provider={p} defaultOpen={p.id === openId} />
      ))}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('providers.addTitle')}</DialogTitle>
            <DialogDescription>{t('providers.addHint')}</DialogDescription>
          </DialogHeader>
          <div className="od-scroll max-h-[60vh] overflow-y-auto pe-1">
            {services && <PresetGrid presets={services.router.presets()} onPick={pick} />}
          </div>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

export default ProvidersPage;
