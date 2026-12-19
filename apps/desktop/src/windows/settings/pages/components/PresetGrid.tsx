import { Cpu, Globe2, KeyRound, Mic, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ProviderPreset } from '@opendive/core';
import { cn } from '@/lib/utils';

export const isSpeechPreset = (p: ProviderPreset): boolean => !p.roles.includes('orchestrator');

function PresetIcon({ preset }: { preset: ProviderPreset }) {
  if (preset.kind === 'openai-compatible') return <Globe2 className="size-4" />;
  if (preset.local) return preset.kind === 'local' ? <Cpu className="size-4" /> : <Server className="size-4" />;
  if (isSpeechPreset(preset)) return <Mic className="size-4" />;
  return <KeyRound className="size-4" />;
}

/** Provider cards. `featured` kinds are shown first and larger (any OpenAI-compatible endpoint, local runtimes). */
export function PresetGrid({
  presets,
  onPick,
  selectedKind,
}: {
  presets: ProviderPreset[];
  onPick: (p: ProviderPreset) => void;
  selectedKind?: string | null;
}) {
  const { t } = useTranslation('settingsPages');
  const featured = presets.filter((p) => p.kind === 'openai-compatible' || p.kind === 'ollama' || p.kind === 'lmstudio');
  const rest = presets.filter((p) => !featured.includes(p));

  const card = (p: ProviderPreset, big: boolean) => (
    <button
      key={p.kind}
      type="button"
      disabled={!!p.unavailable}
      onClick={() => onPick(p)}
      aria-pressed={selectedKind === p.kind}
      title={p.unavailable}
      className={cn(
        'flex flex-col items-start gap-1 rounded-lg border p-3 text-start transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        selectedKind === p.kind ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:bg-surface-2',
        big && 'min-h-20',
        p.unavailable && 'cursor-not-allowed opacity-50',
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        <span className="text-dim">
          <PresetIcon preset={p} />
        </span>
        {p.kind === 'openai-compatible' ? t('providers.kindLabel.openaiCompatible') : p.label}
      </span>
      <span className="text-xs text-dim">
        {p.unavailable
          ? t('providers.comingSoon')
          : p.kind === 'openai-compatible'
            ? t('providers.kindHint.openaiCompatible')
            : p.local
              ? t('providers.kindHint.local')
              : isSpeechPreset(p)
                ? t('providers.kindHint.speech')
                : p.needsApiKey
                  ? t('providers.kindHint.key')
                  : t('providers.kindHint.noKey')}
      </span>
    </button>
  );

  return (
    <div className="space-y-3">
      {featured.length > 0 && <div className="grid gap-2 sm:grid-cols-3">{featured.map((p) => card(p, true))}</div>}
      <div className="grid gap-2 sm:grid-cols-3">{rest.map((p) => card(p, false))}</div>
    </div>
  );
}
