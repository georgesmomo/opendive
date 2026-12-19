import { useState } from 'react';
import { Video } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { estimateImageCostPerHour, getPreset, type CaptureStrategy, type CaptureTarget, type ImageFormat } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useSettings } from '@/settings/store';
import { NumberRow, SelectRow, SliderRow, SwitchRow } from './components/fields';
import { Notice, Page, PageHeader, Section } from './components/layout';
import { formatPricing, useResolvedModel } from './lib/models';
import { fmtCompact, fmtInt, fmtNumber, fmtPercent, unitLabel } from '@/i18n/format';

/** The model that receives the screenshots: the vision role, else the orchestrator. */
function useImageModel() {
  const roles = useSettings((s) => s.settings.roles);
  const binding = roles.vision ?? roles.orchestrator;
  const resolved = useResolvedModel(binding);
  return { binding, ...resolved };
}

export function VideoCostDialog({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation('settingsPages');
  const capture = useSettings((s) => s.settings.capture);
  const { binding, pricing, provider } = useImageModel();
  const [understood, setUnderstood] = useState(false);

  const width = capture.maxWidth;
  const height = Math.round((capture.maxWidth * 9) / 16);
  const free = !!provider && !!getPreset(provider.kind)?.local;
  const est = estimateImageCostPerHour({ fps: capture.video.fps, width, height, pricing: free ? { input: 0 } : (pricing ?? {}) });
  const usd = est.usdPerHour;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Video className="size-4" /> {t('capture.videoWarning.title')}
          </DialogTitle>
          <DialogDescription>{t('capture.videoWarning.body')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 rounded-md border border-line bg-surface-2 p-3 text-sm" data-testid="video-estimate">
          <div className="text-xs text-dim">
            {t('capture.videoWarning.basis', { fps: fmtNumber(capture.video.fps, { maximumFractionDigits: 1 }), width: fmtInt(width), height: fmtInt(height), model: binding ? binding.model : t('capture.videoWarning.noModel') })}
          </div>
          <div>{t('capture.videoWarning.images', { count: Math.round(est.imagesPerHour), tokens: fmtCompact(est.tokensPerHour) })}</div>
          {free ? (
            <div className="font-medium">{t('capture.videoWarning.free')}</div>
          ) : usd === undefined ? (
            <div className="font-medium text-warn">{binding ? t('capture.videoWarning.unknownPricing', { model: binding.model }) : t('capture.videoWarning.noModelPricing')}</div>
          ) : (
            <div className="font-medium">{t('capture.videoWarning.cost', { usd: usd < 0.01 ? `<${fmtNumber(0.01, { minimumFractionDigits: 2 })}` : fmtNumber(usd, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</div>
          )}
          {pricing && !free && <div className="text-xs text-dim">{t('capture.videoWarning.priceBasis', { price: formatPricing(pricing) })}</div>}
        </div>
        <ul className="list-disc space-y-1 ps-5 text-xs text-dim">
          <li>{t('capture.videoWarning.tip1')}</li>
          <li>{t('capture.videoWarning.tip2', { sec: capture.video.autoOffIdleSec })}</li>
        </ul>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          <span>{t('capture.videoWarning.ack')}</span>
        </label>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t('capture.videoWarning.keepCapture')}
          </Button>
          <Button type="button" disabled={!understood} onClick={onConfirm}>
            {t('capture.videoWarning.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const targetKind = (t: CaptureTarget): 'active-window' | 'primary-screen' | 'all-screens' | 'display' => (typeof t === 'string' ? t : 'display');

export function CapturePage() {
  const { t } = useTranslation('settingsPages');
  const capture = useSettings((s) => s.settings.capture);
  const perception = useSettings((s) => s.settings.perception);
  const update = useSettings((s) => s.update);
  const [asking, setAsking] = useState(false);

  const setMode = (mode: 'capture' | 'video') => {
    if (mode === 'video' && !capture.video.costWarningAcknowledged) {
      setAsking(true);
      return;
    }
    update({ capture: { mode } });
  };

  return (
    <Page>
      <PageHeader title={t('capture.title')} description={t('capture.description')} />
      <Section title={t('capture.modeTitle')}>
        <SelectRow
          label={t('capture.mode')}
          hint={t('capture.modeHint')}
          value={capture.mode}
          options={[
            { value: 'capture', label: t('capture.modes.capture') },
            { value: 'video', label: t('capture.modes.video') },
          ]}
          onChange={setMode}
        />
        {capture.mode === 'video' && (
          <div className="px-4 py-3">
            <Notice tone="warn" title={t('capture.videoActiveTitle')}>
              {t('capture.videoActive')}
            </Notice>
          </div>
        )}
        <SelectRow
          label={t('capture.strategy')}
          hint={t(`capture.strategies.${capture.strategy}Hint`)}
          value={capture.strategy}
          options={(['adaptive', 'fixed', 'on-demand'] as CaptureStrategy[]).map((s) => ({ value: s, label: t(`capture.strategies.${s}`) }))}
          onChange={(strategy) => update({ capture: { strategy } })}
        />
        {capture.strategy === 'adaptive' && (
          <>
            <NumberRow label={t('capture.minInterval')} hint={t('capture.minIntervalHint')} unit={unitLabel('millisecond')} value={capture.minIntervalMs} min={50} max={60000} step={50} integer onCommit={(v) => update({ capture: { minIntervalMs: v } })} />
            <NumberRow label={t('capture.maxInterval')} hint={t('capture.maxIntervalHint')} unit={unitLabel('millisecond')} value={capture.maxIntervalMs} min={0} max={600000} step={500} integer onCommit={(v) => update({ capture: { maxIntervalMs: v } })} />
            <SliderRow
              label={t('capture.changeThreshold')}
              hint={t('capture.changeThresholdHint')}
              value={capture.changeThreshold}
              min={0.005}
              max={0.3}
              step={0.005}
              format={(v) => fmtPercent(v, 1)}
              onChange={(v) => update({ capture: { changeThreshold: v } })}
            />
          </>
        )}
        {capture.strategy === 'fixed' && (
          <NumberRow label={t('capture.fixedInterval')} hint={t('capture.fixedIntervalHint')} unit={unitLabel('millisecond')} value={capture.fixedIntervalMs} min={100} max={600000} step={100} integer onCommit={(v) => update({ capture: { fixedIntervalMs: v } })} />
        )}
      </Section>

      <Section title={t('capture.imageTitle')} description={t('capture.imageDescription')}>
        <SelectRow
          label={t('capture.target')}
          hint={t('capture.targetHint')}
          value={targetKind(capture.target)}
          options={[
            { value: 'active-window', label: t('capture.targets.active-window') },
            { value: 'primary-screen', label: t('capture.targets.primary-screen') },
            { value: 'all-screens', label: t('capture.targets.all-screens') },
            { value: 'display', label: t('capture.targets.display') },
          ]}
          onChange={(k) => update({ capture: { target: k === 'display' ? { display: 0 } : k } })}
        />
        {typeof capture.target === 'object' && (
          <NumberRow label={t('capture.displayIndex')} hint={t('capture.displayIndexHint')} value={capture.target.display} min={0} max={16} integer onCommit={(v) => update({ capture: { target: { display: v } } })} />
        )}
        <NumberRow label={t('capture.maxWidth')} hint={t('capture.maxWidthHint')} unit="px" value={capture.maxWidth} min={320} max={7680} step={64} integer onCommit={(v) => update({ capture: { maxWidth: v } })} />
        <SelectRow
          label={t('capture.format')}
          hint={t('capture.formatHint')}
          value={capture.format}
          options={(['jpeg', 'webp', 'png'] as ImageFormat[]).map((f) => ({ value: f, label: f.toUpperCase() }))}
          onChange={(format) => update({ capture: { format } })}
        />
        <SliderRow label={t('capture.quality')} hint={capture.format === 'png' ? t('capture.qualityPng') : t('capture.qualityHint')} value={capture.quality} min={10} max={100} step={5} disabled={capture.format === 'png'} format={(v) => `${v}`} onChange={(v) => update({ capture: { quality: v } })} />
      </Section>

      <Section title={t('capture.perceptionTitle')} description={t('capture.perceptionDescription')}>
        <SwitchRow label={t('capture.a11y')} hint={t('capture.a11yHint')} checked={perception.accessibilityTree} onChange={(v) => update({ perception: { accessibilityTree: v } })} />
        {/* The marks are the elements of the accessibility tree: without the tree there is nothing to number. */}
        <SwitchRow
          label={t('capture.som')}
          hint={perception.accessibilityTree ? t('capture.somHint') : t('capture.somNeedsA11y')}
          checked={perception.setOfMarks && perception.accessibilityTree}
          disabled={!perception.accessibilityTree}
          onChange={(v) => update({ perception: { setOfMarks: v } })}
        />
        <NumberRow label={t('capture.maxNodes')} hint={t('capture.maxNodesHint')} value={perception.maxNodes} min={10} max={2000} step={10} integer disabled={!perception.accessibilityTree} onCommit={(v) => update({ perception: { maxNodes: v } })} />
        {!perception.accessibilityTree && !perception.setOfMarks && (
          <div className="px-4 py-3">
            <Notice tone="warn">{t('capture.perceptionNone')}</Notice>
          </div>
        )}
      </Section>

      <Section title={t('capture.videoTitle')} description={t('capture.videoDescription')}>
        <NumberRow label={t('capture.fps')} hint={t('capture.fpsHint')} unit="fps" value={capture.video.fps} min={0.1} max={10} step={0.1} onCommit={(v) => update({ capture: { video: { fps: v } } })} />
        <NumberRow label={t('capture.autoOff')} hint={t('capture.autoOffHint')} unit={unitLabel('second')} value={capture.video.autoOffIdleSec} min={0} max={86400} integer onCommit={(v) => update({ capture: { video: { autoOffIdleSec: v } } })} />
        <SwitchRow
          label={t('capture.ack')}
          hint={t('capture.ackHint')}
          checked={capture.video.costWarningAcknowledged}
          onChange={(v) => update({ capture: { video: { costWarningAcknowledged: v }, ...(v ? {} : { mode: 'capture' as const }) } })}
        />
      </Section>

      <VideoCostDialog
        open={asking}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          update({ capture: { mode: 'video', video: { costWarningAcknowledged: true } } });
          setAsking(false);
        }}
      />
    </Page>
  );
}

export default CapturePage;
