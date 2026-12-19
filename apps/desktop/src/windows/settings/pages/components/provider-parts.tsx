/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useState } from 'react';
import { ExternalLink, KeyRound, Loader2, Plug, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getPreset, type ConnectionTestResult, type ProviderConfig } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errMessage, openExternal } from '../lib/shell';
import { hintForError, removeApiKey, storeApiKey } from '../lib/providers';
import { patchProvider } from '../lib/providerActions';
import { useServices } from '../lib/services';
import { Notice } from './layout';
import { fmtInt } from '@/i18n/format';

/** Where the secrets live, as a short sentence. */
export function useSecretBackend(): 'keychain' | 'file' | null {
  const services = useServices();
  const [backend, setBackend] = useState<'keychain' | 'file' | null>(null);
  useEffect(() => {
    if (!services) return;
    let alive = true;
    services.platform.secrets
      .backend()
      .then((b) => alive && setBackend(b))
      .catch(() => alive && setBackend(null));
    return () => {
      alive = false;
    };
  }, [services]);
  return backend;
}

export function SecretBackendNote() {
  const { t } = useTranslation('settingsPages');
  const backend = useSecretBackend();
  if (!backend) return null;
  if (backend === 'file') return <Notice tone="warn">{t('providers.keyStoredFile')}</Notice>;
  return <p className="text-xs text-dim">{t('providers.keyStoredKeychain')}</p>;
}

/**
 * API key entry. The key goes straight to `platform.secrets` under a generated `apiKeyRef`; the settings
 * only ever hold that reference. Once saved only "key saved" + replace / delete is shown.
 */
export function ApiKeyField({ provider, autoFocus, onSaved }: { provider: ProviderConfig; autoFocus?: boolean; onSaved?: (ref: string) => void }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [value, setValue] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stored, setStored] = useState<boolean | null>(null);

  useEffect(() => {
    if (!services || !provider.apiKeyRef) {
      setStored(false);
      return;
    }
    let alive = true;
    services.platform.secrets
      .get(provider.apiKeyRef)
      .then((v) => alive && setStored(!!v))
      .catch(() => alive && setStored(false));
    return () => {
      alive = false;
    };
  }, [services, provider.apiKeyRef]);

  const save = async () => {
    if (!services || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const ref = await storeApiKey(services.platform.secrets, provider, value);
      patchProvider(provider.id, { apiKeyRef: ref });
      setValue('');
      setReplacing(false);
      setStored(true);
      onSaved?.(ref);
    } catch (e) {
      setError(t('providers.keySaveFailed', { error: errMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!services) return;
    setBusy(true);
    setError(null);
    try {
      await removeApiKey(services.platform.secrets, provider);
      patchProvider(provider.id, { apiKeyRef: undefined });
      setStored(false);
    } catch (e) {
      setError(t('providers.keySaveFailed', { error: errMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const preset = getPreset(provider.kind);
  const showInput = !provider.apiKeyRef || stored === false || replacing;

  return (
    <div className="w-full space-y-1.5">
      {!showInput ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-good-soft px-2 py-1 text-xs text-good">
            <KeyRound className="size-3.5" /> {t('providers.keySaved')}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => setReplacing(true)}>
            {t('providers.replaceKey')}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void remove()}>
            <Trash2 /> {t('providers.deleteKey')}
          </Button>
        </div>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            autoFocus={autoFocus}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={preset?.needsApiKey ? t('providers.keyPlaceholder') : t('providers.keyOptionalPlaceholder')}
            aria-label={t('providers.apiKey')}
            spellCheck={false}
          />
          <Button type="submit" size="sm" disabled={busy || !value.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <KeyRound />} {t('providers.saveKey')}
          </Button>
          {replacing && (
            <Button type="button" variant="ghost" size="sm" onClick={() => (setReplacing(false), setValue(''))}>
              {t('common.cancel')}
            </Button>
          )}
        </form>
      )}
      {preset?.keyUrl && showInput && (
        <button type="button" onClick={() => void openExternal(preset.keyUrl as string)} className="inline-flex items-center gap-1 text-xs text-brand-text hover:underline">
          <ExternalLink className="size-3" /> {t('providers.getKey', { provider: preset.label })}
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function ConnectionResult({ result, provider }: { result: ConnectionTestResult; provider: ProviderConfig }) {
  const { t } = useTranslation('settingsPages');
  if (result.ok) {
    return (
      <Notice tone="good" role="status" title={t('providers.testOk')}>
        {[
          result.latencyMs !== undefined ? t('providers.testLatency', { ms: fmtInt(result.latencyMs) }) : null,
          result.models !== undefined ? t('providers.testModels', { count: result.models }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Notice>
    );
  }
  const hint = hintForError(result.error ?? '', provider.kind);
  return (
    <Notice tone="danger" title={t('providers.testFailed')}>
      <p>{result.error}</p>
      <p className="mt-1 text-foreground">{t(`providers.hints.${hint}`)}</p>
    </Notice>
  );
}

/** "Test connection" button + its result. */
export function TestPanel({
  provider,
  model,
  onResult,
  autoRun,
}: {
  provider: ProviderConfig;
  model?: string;
  onResult?: (r: ConnectionTestResult) => void;
  autoRun?: boolean;
}) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ConnectionTestResult | null>(null);

  const run = async () => {
    if (!services) return;
    setRunning(true);
    setResult(null);
    let r: ConnectionTestResult;
    try {
      services.router.invalidate(provider.id);
      r = await services.router.testConnection(provider, { model });
    } catch (e) {
      r = { ok: false, error: errMessage(e) };
    }
    setResult(r);
    setRunning(false);
    onResult?.(r);
  };

  useEffect(() => {
    if (autoRun && services) void run();
    // run once when the services are ready
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, !!services]);

  return (
    <div className="w-full space-y-2">
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={running || !services} onClick={() => void run()}>
          {running ? <Loader2 className="animate-spin" /> : <Plug />} {running ? t('providers.testing') : t('providers.test')}
        </Button>
      </div>
      {result && <ConnectionResult result={result} provider={provider} />}
    </div>
  );
}

/** Key/value editor for extra headers and provider extras. */
export function KeyValueEditor({
  value,
  onChange,
  suggestedKeys = [],
  keyPlaceholder,
  valuePlaceholder,
  ariaLabel,
}: {
  value: Record<string, string> | undefined;
  onChange: (v: Record<string, string>) => void;
  suggestedKeys?: string[];
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  ariaLabel: string;
}) {
  const { t } = useTranslation('settingsPages');
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  const entries = Object.entries(value ?? {});
  const add = () => {
    const key = k.trim();
    if (!key) return;
    onChange({ ...(value ?? {}), [key]: v });
    setK('');
    setV('');
  };
  return (
    <div className="w-full space-y-2" role="group" aria-label={ariaLabel}>
      {entries.map(([key, val]) => (
        <div key={key} className="flex items-center gap-2">
          <code className="w-36 shrink-0 truncate rounded bg-surface-2 px-2 py-1.5 text-xs">{key}</code>
          <Input
            value={val}
            aria-label={`${ariaLabel}: ${key}`}
            className="h-8 font-mono text-xs"
            onChange={(e) => onChange({ ...(value ?? {}), [key]: e.target.value })}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('common.removeItem', { item: key })}
            onClick={() => {
              const next = { ...(value ?? {}) };
              delete next[key];
              onChange(next);
            }}
          >
            <X />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input value={k} list={`kv-${ariaLabel}`} onChange={(e) => setK(e.target.value)} placeholder={keyPlaceholder} aria-label={`${ariaLabel} - ${t('providers.name')}`} className="h-8 w-36 shrink-0" />
        <datalist id={`kv-${ariaLabel}`}>
          {suggestedKeys.filter((s) => !(value && s in value)).map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <Input
          value={v}
          onChange={(e) => setV(e.target.value)}
          placeholder={valuePlaceholder}
          aria-label={`${ariaLabel} - ${t('providers.value')}`}
          className="h-8 font-mono text-xs"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={!k.trim()} onClick={add}>
          <Plus /> {t('common.add')}
        </Button>
      </div>
    </div>
  );
}
