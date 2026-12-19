/**
 * Human sentence of an agent step ("Click “Reply”", "Clic sur « Répondre »"…), built in the UI from the
 * structured tool call (tool name + arguments + resolved element names) through i18next keys
 * `panel:step.*`. The core's English `summary` stays untouched for logs and audit; it is only the
 * fallback here (unknown tool, or an event recorded before `targetLabels` existed).
 *
 * Every tool of `packages/core/src/agent/tools.ts` has a phrase; `step-sentence.test.ts` enforces it.
 */
import type { TFunction } from 'i18next';
import type { ToolCallInfo } from '@opendive/core';
import { fmtNumber } from '@/i18n/format';

export type StepState = 'running' | 'ok' | 'failed';

/** Tools that have a translated sentence (keep in sync with `toolSchemas`; the test checks it). */
export const STEP_TOOLS = [
  'screenshot', 'click', 'type_text', 'press_key', 'scroll', 'drag', 'move_mouse', 'open_app', 'list_windows', 'focus_window', 'wait',
  'read_clipboard', 'write_clipboard', 'annotate', 'clear_annotations', 'ask_user', 'use_skill', 'read_skill_resource', 'done',
  'read_page', 'activate_item', 'open_url', 'note',
] as const;

const KNOWN = new Set<string>(STEP_TOOLS);

type Args = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One line, at most `max` characters. */
function clip(s: string, max = 40): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Past tense of the core's English imperative summaries, used only for events without structured data. */
const PAST: Record<string, string> = {
  Click: 'Clicked', 'Double-click': 'Double-clicked', 'Right-click': 'Right-clicked', Type: 'Typed', Press: 'Pressed', Scroll: 'Scrolled',
  Open: 'Opened', Move: 'Moved', Drag: 'Dragged', Wait: 'Waited', Highlight: 'Highlighted', Take: 'Took', Focus: 'Focused', Select: 'Selected',
  Launch: 'Launched', Switch: 'Switched', Look: 'Looked', Annotate: 'Annotated', Show: 'Showed', Copy: 'Copied', Paste: 'Pasted', Close: 'Closed',
};

function legacySentence(summary: string, state: StepState, lang: string): string {
  if (state !== 'ok' || !lang.startsWith('en')) return summary;
  const m = /^(Double-click|Right-click|[A-Z][a-z]+)\b(.*)$/.exec(summary);
  if (!m || !PAST[m[1]!]) return summary;
  const rest = m[2]!.replace(/(”|")\s+button$/, '$1');
  return PAST[m[1]!] + rest;
}

/** `true` when the call points at an element by number, whose name only `targetLabels` can give. */
function pointsAtElement(name: string, i: Args): boolean {
  if (name === 'drag') return i.from_element !== undefined || i.to_element !== undefined;
  if (name === 'click' || name === 'move_mouse' || name === 'scroll' || name === 'type_text') return i.element !== undefined;
  return false;
}

function formatKey(t: TFunction, raw: string): string {
  const k = raw.trim();
  const lower = k.toLowerCase();
  const fallback = k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1);
  return /^[a-z0-9_]+$/.test(lower) ? t(`step.keys.${lower}`, { defaultValue: fallback }) : fallback;
}

function formatCombo(t: TFunction, combo: string): string {
  return combo.split('+').filter((p) => p.trim()).map((p) => formatKey(t, p)).join('+');
}

function targetPhrase(t: TFunction, label: unknown, element: unknown, x: unknown, y: unknown): string {
  const l = str(label).trim();
  if (l) return t('step.target.label', { label: clip(l) });
  const n = num(element);
  if (n !== undefined) return t('step.target.element', { n });
  const px = num(x);
  const py = num(y);
  if (px !== undefined && py !== undefined) return `(${Math.round(px)}, ${Math.round(py)})`;
  return t('step.target.here');
}

/** "0.2" / "0,2": seconds with one decimal at most, in the interface language. */
const seconds = (v: unknown, lang: string): string => fmtNumber(Math.round((num(v) ?? 0) * 10) / 10, { maximumFractionDigits: 1 }, lang);

/**
 * @param t `panel`-namespace translate function (`useTranslation('panel').t`, or `i18n.getFixedT(lng, 'panel')`).
 * @param lang Active language, only used by the legacy fallback.
 */
export function buildStepSentence(t: TFunction, call: Pick<ToolCallInfo, 'name' | 'input' | 'summary' | 'targetLabels'>, state: StepState, lang = 'en'): string {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Args;
  if (!KNOWN.has(call.name) || (call.targetLabels === undefined && pointsAtElement(call.name, i))) {
    return legacySentence(call.summary, state, lang);
  }
  const tense = state === 'ok' ? 'ok' : 'now';
  const p = (path: string, vars: Record<string, unknown> = {}): string => t(`step.${path}.${tense}`, vars as never) as unknown as string;
  const labels = call.targetLabels ?? {};

  switch (call.name) {
    case 'screenshot': return p('screenshot');
    case 'click': {
      const variant = i.count === 2 ? 'double' : i.count === 3 ? 'triple' : i.button === 'right' ? 'right' : i.button === 'middle' ? 'middle' : 'single';
      const mods = Array.isArray(i.modifiers) ? (i.modifiers as unknown[]).map((m) => formatKey(t, str(m))).join('+') : '';
      const sentence = p(`click.${variant}`, { target: targetPhrase(t, labels.target, i.element, i.x, i.y) });
      return mods ? `${mods}+${sentence}` : sentence;
    }
    case 'type_text': {
      const text = clip(str(i.text));
      return i.element !== undefined
        ? p('type.into', { text, target: targetPhrase(t, labels.target, i.element, undefined, undefined) })
        : p('type.plain', { text });
    }
    case 'press_key': {
      const combo = formatCombo(t, str(i.combo));
      return p(combo.includes('+') ? 'press.shortcut' : 'press.key', { combo });
    }
    case 'scroll': {
      const direction = t(`step.direction.${['up', 'down', 'left', 'right'].includes(str(i.direction)) ? str(i.direction) : 'down'}`);
      const over = i.element !== undefined || (i.x !== undefined && i.y !== undefined);
      return over ? p('scroll.over', { direction, target: targetPhrase(t, labels.target, i.element, i.x, i.y) }) : p('scroll.plain', { direction });
    }
    case 'drag':
      return p('drag', {
        from: targetPhrase(t, labels.from, i.from_element, i.from_x, i.from_y),
        to: targetPhrase(t, labels.to, i.to_element, i.to_x, i.to_y),
      });
    case 'move_mouse': return p('move_mouse', { target: targetPhrase(t, labels.target, i.element, i.x, i.y) });
    case 'open_app': return p('open_app', { name: clip(str(i.name)) });
    case 'list_windows': return p('list_windows');
    case 'focus_window': return p('focus_window', { id: clip(str(i.window_id)) });
    case 'wait': return p(i.until_change ? 'wait.untilChange' : 'wait.plain', { s: seconds(i.seconds, lang) });
    case 'read_clipboard': return p('read_clipboard');
    case 'write_clipboard': return p('write_clipboard', { text: clip(str(i.text)) });
    case 'annotate': return p('annotate', { count: Array.isArray(i.items) ? i.items.length : 0 });
    case 'clear_annotations': return p('clear_annotations');
    case 'ask_user': return p('ask_user', { question: clip(str(i.question), 120) });
    case 'use_skill': return p('use_skill', { id: clip(str(i.skill_id)) });
    case 'read_skill_resource': return p('read_skill_resource', { path: clip(str(i.path), 80) });
    case 'done': return p('done');
    case 'read_page': return str(i.find).trim() ? p('read_page.find', { text: clip(str(i.find)) }) : p('read_page.all');
    case 'activate_item': {
      const label = str(labels.target).trim();
      return label ? p('activate_item.label', { label: clip(label) }) : p('activate_item.number', { n: num(i.item) ?? '?' });
    }
    case 'open_url': return p('open_url', { url: clip(str(i.url), 60) });
    case 'note': return p('note');
    default: return call.summary;
  }
}
