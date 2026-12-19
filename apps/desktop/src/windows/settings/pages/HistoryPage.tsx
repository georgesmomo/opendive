/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { defaultSettings, exportSettings, importSettings, type AuditEntry, type SessionRecord, type Settings } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { SelectControl } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { pickTextFile, saveTextFile } from './lib/files';
import { fmtDateTime, fmtInt, fmtUsd } from '@/i18n/format';
import { errMessage } from './lib/shell';
import { useServices } from './lib/services';

const ALL = '__all__';
const PAGE = 100;

/** Session costs in the interface language ("$0.012", "0,012 $", "< $0.01"). */
export const formatCost = (usd?: number): string =>
  usd === undefined ? '-' : usd === 0 ? fmtUsd(0, 0) : usd < 0.01 ? `< ${fmtUsd(0.01)}` : fmtUsd(usd, usd < 1 ? 3 : 2);

function Sessions({ selected, onSelect, refreshKey }: { selected: string | null; onSelect: (id: string | null) => void; refreshKey: number }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [rows, setRows] = useState<SessionRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!services) return;
    let alive = true;
    services.platform.history
      .sessions({ limit: 100 })
      .then((r) => alive && (setRows(r), setError(null)))
      .catch((e) => alive && (setRows([]), setError(errMessage(e))));
    return () => {
      alive = false;
    };
  }, [services, refreshKey]);
  const fmt = useMemo(() => ({ format: (d: number) => fmtDateTime(d, { dateStyle: 'medium', timeStyle: 'short' }) }), []);
  const total = (rows ?? []).reduce((a, r) => a + (r.costUsd ?? 0), 0);

  return (
    <Section title={t('history.sessionsTitle')} description={rows ? t('history.sessionsSummary', { count: rows.length, cost: formatCost(total) }) : undefined}>
      {error && (
        <div className="px-4 py-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {rows?.length === 0 && !error && <p className="px-4 py-3 text-sm text-dim">{t('history.noSessions')}</p>}
      {rows && rows.length > 0 && (
        <div className="od-scroll max-h-72 overflow-y-auto">
          <table className="w-full text-start text-xs">
            <thead className="sticky top-0 bg-surface text-dim">
              <tr>
                <th className="px-4 py-2 font-medium">{t('history.when')}</th>
                <th className="py-2 font-medium">{t('history.session')}</th>
                <th className="py-2 text-end font-medium">{t('history.tokens')}</th>
                <th className="px-4 py-2 text-end font-medium">{t('history.cost')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={cn('cursor-pointer border-t border-line hover:bg-surface-2', selected === r.id && 'bg-brand-soft')} onClick={() => onSelect(selected === r.id ? null : r.id)}>
                  <td className="whitespace-nowrap px-4 py-2 text-dim">{fmt.format(r.startedAt)}</td>
                  <td className="max-w-64 truncate py-2">
                    <button type="button" className="max-w-full truncate text-start outline-none focus-visible:underline" aria-pressed={selected === r.id} onClick={(e) => (e.stopPropagation(), onSelect(selected === r.id ? null : r.id))}>
                      {r.title || r.id}
                    </button>{' '}
                    <span className="text-dim">· {t(`panel:mode.${r.mode}`, { defaultValue: r.mode })}</span>
                  </td>
                  <td className="py-2 text-end tabular-nums text-dim">
                    {fmtInt(r.inputTokens)} / {fmtInt(r.outputTokens)}
                  </td>
                  <td className="px-4 py-2 text-end tabular-nums">{formatCost(r.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function AuditLog({ sessionId, refreshKey }: { sessionId: string | null; refreshKey: number }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState(ALL);
  const [q, setQ] = useState('');

  const load = useCallback(
    async (before?: number) => {
      if (!services) return;
      try {
        const r = await services.platform.history.audit({ sessionId: sessionId ?? undefined, limit: PAGE, before });
        setEntries((cur) => (before === undefined ? r : [...cur, ...r]));
        setMore(r.length === PAGE);
        setError(null);
      } catch (e) {
        setError(errMessage(e));
      }
    },
    [services, sessionId],
  );
  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const kinds = useMemo(() => [...new Set(entries.map((e) => e.kind))].sort(), [entries]);
  const shown = entries.filter((e) => (kind === ALL || e.kind === kind) && (!q.trim() || `${e.summary} ${e.model ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())));
  const fmt = useMemo(() => ({ format: (d: number) => fmtDateTime(d, { dateStyle: 'short', timeStyle: 'medium' }) }), []);

  return (
    <Section
      title={t('history.auditTitle')}
      description={sessionId ? t('history.auditFiltered') : t('history.auditDescription')}
      actions={
        <>
          <SelectControl value={kind} ariaLabel={t('history.kind')} className="min-w-32" options={[{ value: ALL, label: t('history.allKinds') }, ...kinds.map((k) => ({ value: k, label: k }))]} onChange={setKind} />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('history.filterText')} aria-label={t('history.filterText')} className="h-8 w-40" />
        </>
      }
    >
      {error && (
        <div className="px-4 py-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {shown.length === 0 && !error && <p className="px-4 py-3 text-sm text-dim">{t('history.noAudit')}</p>}
      {shown.length > 0 && (
        <ul className="od-scroll max-h-96 divide-y divide-line overflow-y-auto" aria-label={t('history.auditTitle')}>
          {shown.map((e, i) => (
            <li key={e.id ?? i} className="flex gap-3 px-4 py-2 text-xs">
              <span className="w-32 shrink-0 text-dim tabular-nums">{fmt.format(e.at)}</span>
              <span className="w-28 shrink-0 truncate font-mono text-brand-text">{e.kind}</span>
              <span className="min-w-0 flex-1 break-words">{e.summary}</span>
              {e.model && <span className="shrink-0 text-dim">{e.model}</span>}
            </li>
          ))}
        </ul>
      )}
      {more && (
        <div className="px-4 py-2">
          {/* `before` is a time (ms): the native query pages on `at`, not on the row id */}
          <Button type="button" variant="outline" size="sm" onClick={() => void load(entries[entries.length - 1]?.at)}>
            {t('history.loadMore')}
          </Button>
        </div>
      )}
    </Section>
  );
}

export function HistoryPage() {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const settings = useSettings((s) => s.settings);
  const replace = useSettings((s) => s.replace);
  const [session, setSession] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [confirm, setConfirm] = useState<'clear' | 'reset' | null>(null);
  const [alsoKeys, setAlsoKeys] = useState(true);
  const [msg, setMsg] = useState<{ tone: 'good' | 'warn' | 'danger'; text: string; issues?: string[] } | null>(null);
  const [pending, setPending] = useState<{ settings: Settings; issues: string[]; name: string } | null>(null);

  const clearHistory = async () => {
    if (!services) return;
    try {
      await services.platform.history.clear();
      setSession(null);
      setTick((n) => n + 1);
      setMsg({ tone: 'good', text: t('history.cleared') });
    } catch (e) {
      setMsg({ tone: 'danger', text: errMessage(e) });
    }
    setConfirm(null);
  };

  const doExport = async () => {
    try {
      const ok = await saveTextFile('opendive-settings.json', exportSettings(settings));
      if (ok) setMsg({ tone: 'good', text: t('history.exported') });
    } catch (e) {
      setMsg({ tone: 'danger', text: errMessage(e) });
    }
  };

  const doImport = async () => {
    try {
      const f = await pickTextFile();
      if (!f) return;
      const res = importSettings(f.text);
      setPending({ settings: res.settings, issues: res.issues, name: f.name });
      setMsg(null);
    } catch (e) {
      setMsg({ tone: 'danger', text: errMessage(e) });
    }
  };

  const doReset = async () => {
    if (alsoKeys && services) {
      await Promise.all(settings.providers.map((p) => (p.apiKeyRef ? services.platform.secrets.delete(p.apiKeyRef).catch(() => undefined) : undefined)));
    }
    // Everything goes back to its default except the interface language: the user keeps reading the
    // screen they just confirmed in (a French user is not dropped into English).
    const fresh = defaultSettings();
    fresh.general.language = settings.general.language;
    if (settings.general.languageSet) fresh.general.languageSet = true;
    replace(fresh);
    setConfirm(null);
    setMsg({ tone: 'good', text: t('history.resetDone') });
  };

  return (
    <Page wide>
      <PageHeader title={t('history.title')} description={t('history.description')} />
      {msg && (
        <Notice tone={msg.tone} role="status">
          {msg.text}
        </Notice>
      )}
      <Sessions selected={session} onSelect={setSession} refreshKey={tick} />
      <AuditLog sessionId={session} refreshKey={tick} />

      <Section title={t('history.dataTitle')}>
        <Row label={t('history.clear')} hint={t('history.clearHint')} stacked={confirm === 'clear'}>
          {confirm === 'clear' ? (
            <>
              <Button type="button" variant="destructive" size="sm" onClick={() => void clearHistory()}>
                <Trash2 /> {t('history.confirmClear')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                {t('common.cancel')}
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirm('clear')}>
              <Trash2 /> {t('history.clear')}
            </Button>
          )}
        </Row>
      </Section>

      <Section title={t('history.settingsTitle')} description={t('history.settingsDescription')}>
        <Row label={t('history.export')} hint={t('history.exportHint')}>
          <Button type="button" variant="outline" size="sm" onClick={() => void doExport()}>
            <Download /> {t('history.export')}
          </Button>
        </Row>
        <Row label={t('history.import')} hint={t('history.importHint')}>
          <Button type="button" variant="outline" size="sm" onClick={() => void doImport()}>
            <Upload /> {t('history.import')}
          </Button>
        </Row>
        {pending && (
          <div className="space-y-2 px-4 py-3">
            <Notice tone={pending.issues.length ? 'warn' : 'info'} title={t('history.importReady', { name: pending.name })}>
              {pending.issues.length > 0 ? (
                <ul className="list-disc ps-4">
                  {pending.issues.slice(0, 12).map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              ) : (
                t('history.importClean')
              )}
            </Notice>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  replace(pending.settings);
                  setPending(null);
                  setMsg({ tone: 'good', text: t('history.imported') });
                }}
              >
                {t('history.applyImport')}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPending(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}
        <Row label={t('history.reset')} hint={t('history.resetHint')} stacked={confirm === 'reset'}>
          {confirm === 'reset' ? (
            <div className="w-full space-y-2">
              <Notice tone="danger" title={t('history.resetConfirmTitle')}>
                {t('history.resetConfirm')}
              </Notice>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={alsoKeys} onChange={(e) => setAlsoKeys(e.target.checked)} /> {t('history.resetKeys')}
              </label>
              <div className="flex gap-2">
                <Button type="button" variant="destructive" size="sm" onClick={() => void doReset()}>
                  <RotateCcw /> {t('history.confirmReset')}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirm('reset')}>
              <RotateCcw /> {t('history.reset')}
            </Button>
          )}
        </Row>
      </Section>
    </Page>
  );
}

export default HistoryPage;
