/**
 * Tool definitions offered to the model. Tools have no `execute`: the agent loop runs them itself
 * after the safety gate. Names are part of the UI contract (`ToolCallInfo.name`).
 */
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { AgentMode, SensitiveKind } from '../contracts/settings';
import type { ToolTargetLabels } from '../contracts/agent';
import type { Mark } from './marks';

export const SENSITIVE_ENUM = ['none', 'send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings'] as const;
export type DeclaredSensitive = (typeof SENSITIVE_ENUM)[number];

const intent = z.string().describe('Why, in a few words.');
const sensitive = z.enum(SENSITIVE_ENUM).describe('"none" unless the action sends, deletes, pays, enters credentials, installs, runs a shell command, publishes or changes system settings.');
const element = z.number().int().positive().describe('Number N of "[N]" in the element list.');
const coord = (axis: 'x' | 'y') => z.number().describe(`${axis} pixel of the screenshot.`);

export const toolSchemas = {
  screenshot: z.object({
    reason: z.string().optional().describe('Why a fresh look is needed.'),
  }),
  click: z.object({
    element: element.optional(),
    x: coord('x').optional(),
    y: coord('y').optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    count: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe('2 = double-click.'),
    modifiers: z.array(z.enum(['ctrl', 'shift', 'alt', 'meta'])).optional(),
    intent,
    sensitive,
  }),
  type_text: z.object({
    text: z.string().describe('Text to type. Use press_key for Enter/Tab/shortcuts.'),
    element: element.optional().describe('Optional element to click first to focus it.'),
    intent,
    sensitive,
  }),
  press_key: z.object({
    combo: z.string().describe('Key or combo: "Enter", "Tab", "Escape", "ctrl+c", "ctrl+shift+t", "alt+Tab", "cmdOrCtrl+s".'),
    intent,
    sensitive,
  }),
  scroll: z.object({
    direction: z.enum(['up', 'down', 'left', 'right']),
    amount: z.number().int().min(1).max(30).optional().describe('Wheel notches (default 3).'),
    element: element.optional(),
    x: coord('x').optional(),
    y: coord('y').optional(),
    intent,
  }),
  drag: z.object({
    from_element: element.optional(),
    from_x: coord('x').optional(),
    from_y: coord('y').optional(),
    to_element: element.optional(),
    to_x: coord('x').optional(),
    to_y: coord('y').optional(),
    intent,
    sensitive,
  }),
  move_mouse: z.object({
    element: element.optional(),
    x: coord('x').optional(),
    y: coord('y').optional(),
    intent,
  }),
  open_app: z.object({
    name: z.string().describe('Application name, e.g. "Firefox", "Text Editor".'),
    args: z.array(z.string()).optional(),
    intent,
    sensitive,
  }),
  list_windows: z.object({}),
  focus_window: z.object({
    window_id: z.string().describe('Window id from list_windows.'),
    intent,
  }),
  wait: z.object({
    seconds: z.number().min(0).max(30).describe('How long to wait.'),
    until_change: z.boolean().optional().describe('Return early as soon as the screen changes (e.g. waiting for the user to do a step).'),
  }),
  read_clipboard: z.object({}),
  write_clipboard: z.object({
    text: z.string(),
    intent,
    sensitive,
  }),
  annotate: z.object({
    items: z
      .array(
        z.object({
          shape: z.enum(['circle', 'box', 'arrow', 'label', 'highlight']),
          element: element.optional(),
          x: coord('x').optional(),
          y: coord('y').optional(),
          width: z.number().optional(),
          height: z.number().optional(),
          to_element: element.optional().describe('Arrow head target.'),
          to_x: coord('x').optional(),
          to_y: coord('y').optional(),
          label: z.string().optional().describe('Short text shown next to the shape (for "label": the text).'),
        }),
      )
      .min(1)
      .max(20),
  }),
  clear_annotations: z.object({
    ids: z.array(z.string()).optional().describe('Annotation ids to remove; omit to clear all.'),
  }),
  ask_user: z.object({
    question: z.string(),
    choices: z.array(z.string()).optional(),
  }),
  use_skill: z.object({
    skill_id: z.string(),
    params: z.record(z.string(), z.string()).optional(),
  }),
  read_skill_resource: z.object({
    path: z.string().describe('Relative path of a file bundled with the active skill.'),
  }),
  done: z.object({
    summary: z.string().describe('What was accomplished (or why it could not be), for the user, in their language.'),
  }),
  read_page: z.object({
    find: z.string().optional().describe('Only return the lines containing this text (case and accents ignored), e.g. a site name. Searches the whole page.'),
    max_chars: z.number().int().min(500).max(30000).optional().describe('Longest text to return (default 12000).'),
  }),
  activate_item: z.object({
    item: z.number().int().positive().describe('Number N of an item "[#N …]" in the latest read_page text.'),
    intent,
    sensitive,
  }),
  open_url: z.object({
    url: z.string().describe('Full address, e.g. "https://example.org/page".'),
    intent,
    sensitive,
  }),
  note: z.object({
    text: z.string().describe('A finding to remember for the rest of the task, e.g. "page 2 checked (results 11-20): target absent".'),
  }),
} as const;

export type ToolName = keyof typeof toolSchemas;
export type ToolInput<N extends ToolName> = z.infer<(typeof toolSchemas)[N]>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  screenshot: 'Capture a fresh view of the screen (image and/or element list). Use when unsure what is on screen.',
  click: 'Click an element (by its number in the element list) or a point (x,y in screenshot pixels).',
  type_text: 'Type text into the focused field (optionally click an element first to focus it).',
  press_key: 'Press a key or keyboard shortcut.',
  scroll: 'Scroll with the mouse wheel over an element or point (default: center of the screen).',
  drag: 'Drag with the left button from one element/point to another.',
  move_mouse: 'Move the pointer (hover) to an element or point.',
  open_app: 'Launch or bring forward an application by name.',
  list_windows: 'List open windows with their ids and apps.',
  focus_window: 'Bring a window (id from list_windows) to the front.',
  wait: 'Wait for the UI (loading, animations) or for the user to do something.',
  read_clipboard: 'Read the clipboard text.',
  write_clipboard: 'Put text on the clipboard.',
  annotate: 'Draw circles, boxes, arrows or labels on the user\'s screen to show where to look or click.',
  clear_annotations: 'Remove annotations from the screen.',
  ask_user: 'Ask the user a question (missing information, ambiguity, choice). Waits for the answer.',
  use_skill: 'Activate one of the available skills (by id) with its parameters.',
  read_skill_resource: 'Read a file bundled with the active skill.',
  done: 'Finish the task with a short summary for the user.',
  read_page: 'Read the text of the page or document shown in the active window (web page, article, search results…), in reading order and WHOLE, not only the visible part: no scrolling needed. Links, buttons and fields appear inline as [#N role "label" → address]. Use find to check whether a word or a site appears.',
  activate_item: 'Follow a link, press a button or focus a field by its number [#N] in the latest read_page text (no pixel coordinates needed).',
  open_url: 'Open an address in the browser window that has the focus (address bar, type, Enter).',
  note: 'Write down a finding to remember for the rest of the task (kept even when old screenshots are dropped).',
};

/** Tools that touch input / the OS (need the safety gate, refused outside act mode). */
export const ACTING_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  'click', 'type_text', 'press_key', 'scroll', 'drag', 'move_mouse', 'open_app', 'focus_window', 'write_clipboard', 'activate_item', 'open_url',
]);

const OBSERVE_TOOLS: ToolName[] = ['screenshot', 'list_windows', 'wait', 'read_clipboard', 'annotate', 'clear_annotations', 'ask_user', 'use_skill', 'read_skill_resource', 'done', 'read_page', 'note'];

/** Tools that need `A11yApi.pageText` / `activateItem` on the platform. */
const PAGE_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>(['read_page', 'activate_item']);

export function toolsForMode(mode: AgentMode, opts: { skills?: boolean; skillActive?: boolean; pageText?: boolean } = {}): ToolName[] {
  const all = Object.keys(toolSchemas) as ToolName[];
  let names = mode === 'act' ? all : OBSERVE_TOOLS;
  if (!opts.skills) names = names.filter((n) => n !== 'use_skill');
  if (!opts.skillActive) names = names.filter((n) => n !== 'read_skill_resource');
  if (!opts.pageText) names = names.filter((n) => !PAGE_TOOLS.has(n));
  return names;
}

export function isToolAllowed(name: string, mode: AgentMode): boolean {
  if (!(name in toolSchemas)) return false;
  return mode === 'act' || !ACTING_TOOLS.has(name as ToolName);
}

export function buildToolSet(names: ToolName[]): ToolSet {
  const set: ToolSet = {};
  for (const n of names) set[n] = tool({ description: TOOL_DESCRIPTIONS[n], inputSchema: toolSchemas[n] as z.ZodObject });
  return set;
}

// ───────────────────────────── summaries ─────────────────────────────

function q(s: string, max = 40): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return `“${one.length > max ? `${one.slice(0, max - 1)}…` : one}”`;
}

function describeTarget(input: { element?: number; x?: number; y?: number }, marks: Mark[]): string {
  if (input.element !== undefined) {
    const m = marks.find((k) => k.n === input.element);
    if (m) return m.name.trim() ? `${q(m.name)} ${m.role}` : `${m.role} #${m.n}`;
    return `element #${input.element}`;
  }
  if (input.x !== undefined && input.y !== undefined) return `(${Math.round(input.x)}, ${Math.round(input.y)})`;
  return 'the current position';
}

/** One-line human summary ("Click “Send” button"). Uses screen names: UI only, never sent to the model. */
export function summarizeToolCall(name: string, input: unknown, marks: Mark[] = []): string {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'screenshot': return 'Look at the screen';
    case 'click': {
      const verb = i.count === 2 ? 'Double-click' : i.count === 3 ? 'Triple-click' : i.button === 'right' ? 'Right-click' : i.button === 'middle' ? 'Middle-click' : 'Click';
      const mods = Array.isArray(i.modifiers) && i.modifiers.length ? `${(i.modifiers as string[]).join('+')}+` : '';
      return `${mods}${verb} ${describeTarget(i as { element?: number; x?: number; y?: number }, marks)}`;
    }
    case 'type_text': {
      const into = i.element !== undefined ? ` into ${describeTarget(i as { element?: number }, marks)}` : '';
      return `Type ${q(String(i.text ?? ''))}${into}`;
    }
    case 'press_key': return `Press ${String(i.combo ?? '')}`;
    case 'scroll': {
      const where = i.element !== undefined || i.x !== undefined ? ` over ${describeTarget(i as { element?: number; x?: number; y?: number }, marks)}` : '';
      return `Scroll ${String(i.direction ?? 'down')}${where}`;
    }
    case 'drag': {
      const from = describeTarget({ element: i.from_element as number, x: i.from_x as number, y: i.from_y as number }, marks);
      const to = describeTarget({ element: i.to_element as number, x: i.to_x as number, y: i.to_y as number }, marks);
      return `Drag ${from} to ${to}`;
    }
    case 'move_mouse': return `Point at ${describeTarget(i as { element?: number; x?: number; y?: number }, marks)}`;
    case 'open_app': return `Open ${String(i.name ?? '')}`;
    case 'list_windows': return 'List open windows';
    case 'focus_window': return `Switch to window ${String(i.window_id ?? '')}`;
    case 'wait': return i.until_change ? `Wait up to ${String(i.seconds ?? 0)} s for the screen to change` : `Wait ${String(i.seconds ?? 0)} s`;
    case 'read_clipboard': return 'Read the clipboard';
    case 'write_clipboard': return `Copy ${q(String(i.text ?? ''))} to the clipboard`;
    case 'annotate': {
      const n = Array.isArray(i.items) ? i.items.length : 0;
      return `Show ${n} annotation${n === 1 ? '' : 's'} on screen`;
    }
    case 'clear_annotations': return 'Clear annotations';
    case 'ask_user': return `Ask: ${String(i.question ?? '')}`;
    case 'use_skill': return `Use skill ${q(String(i.skill_id ?? ''))}`;
    case 'read_skill_resource': return `Read skill file ${String(i.path ?? '')}`;
    case 'done': return 'Done';
    case 'read_page': return typeof i.find === 'string' && i.find.trim() ? `Find ${q(i.find)} in the page` : 'Read the page';
    case 'activate_item': return `Open item #${String(i.item ?? '?')}`;
    case 'open_url': return `Open address ${q(String(i.url ?? ''), 60)}`;
    case 'note': return 'Take a note';
    default: return name;
  }
}

/**
 * Structured companion of `summarizeToolCall`: the screen names of the elements a call points at, so the
 * UI can write its own (translated) sentence from `name` + `input` + these labels. UI only, never sent to
 * the model. Unnamed or unknown elements are simply left out.
 */
export function describeToolTargetLabels(name: string, input: unknown, marks: Mark[] = []): ToolTargetLabels {
  const i = (input ?? {}) as Record<string, unknown>;
  const label = (n: unknown): string | undefined => {
    if (typeof n !== 'number') return undefined;
    const m = marks.find((k) => k.n === n);
    return m && m.name.trim() ? m.name.replace(/\s+/g, ' ').trim() : undefined;
  };
  const out: ToolTargetLabels = {};
  switch (name) {
    case 'click':
    case 'type_text':
    case 'scroll':
    case 'move_mouse': {
      const target = label(i.element);
      if (target) out.target = target;
      break;
    }
    case 'drag': {
      const from = label(i.from_element);
      const to = label(i.to_element);
      if (from) out.from = from;
      if (to) out.to = to;
      break;
    }
  }
  return out;
}

export function isSensitiveKind(v: unknown): v is SensitiveKind {
  return typeof v === 'string' && v !== 'none' && (SENSITIVE_ENUM as readonly string[]).includes(v);
}

// ───────────────────────────── tolerant argument repair ─────────────────────────────
//
// Small and local models fill the strict schemas above imperfectly: numbers as strings ("3", "[3]"),
// `null` for unused optional fields, a forgotten `intent`/`sensitive`, a misspelt enum, `key` instead of
// `combo`... The published JSON schema stays strict (good guidance for the model); this layer only runs
// when validation FAILED (AI SDK `repairToolCall`) and never invents an action: it normalises the shape
// and re-validates with the very same zod schema. The safety gate does not depend on `sensitive`
// being declared (it detects sensitivity itself), so defaulting it to "none" weakens nothing.

/** Usage examples quoted back to the model when a call stays invalid. */
const USAGE: Partial<Record<ToolName, string>> = {
  click: '{"element": 3, "intent": "open the menu", "sensitive": "none"}',
  type_text: '{"text": "hello", "intent": "write the text", "sensitive": "none"}',
  press_key: '{"combo": "Enter", "intent": "confirm", "sensitive": "none"}',
  scroll: '{"direction": "down", "amount": 3, "intent": "see more"}',
  open_app: '{"name": "Firefox", "intent": "open the browser", "sensitive": "none"}',
  focus_window: '{"window_id": "<id from list_windows>", "intent": "switch window"}',
  wait: '{"seconds": 2}',
  ask_user: '{"question": "Which file?"}',
  done: '{"summary": "what was done, or why it could not be done"}',
  read_page: '{"find": "example.org"}',
  activate_item: '{"item": 12, "intent": "next page", "sensitive": "none"}',
  open_url: '{"url": "https://example.org", "intent": "open the page", "sensitive": "none"}',
  note: '{"text": "page 1 checked: not there"}',
};

const NAME_ALIASES: Record<string, ToolName> = {
  finish: 'done', complete: 'done', task_complete: 'done', task_done: 'done', stop: 'done',
  type: 'type_text', input_text: 'type_text', write_text: 'type_text', keyboard_type: 'type_text', enter_text: 'type_text',
  key: 'press_key', press: 'press_key', keypress: 'press_key', hotkey: 'press_key', send_keys: 'press_key',
  click_element: 'click', left_click: 'click', mouse_click: 'click', tap: 'click',
  take_screenshot: 'screenshot', look: 'screenshot', observe: 'screenshot',
  launch_app: 'open_app', open_application: 'open_app', launch: 'open_app',
  sleep: 'wait', ask: 'ask_user', question: 'ask_user',
};

/** Canonical tool name for what the model wrote ("Click", "functions.click", "press-key"…), or undefined. */
export function canonicalToolName(raw: string): ToolName | undefined {
  if (raw in toolSchemas) return raw as ToolName;
  const k = raw.trim().toLowerCase().replace(/^(functions|tools|tool|default_api|computer)[.:/]/, '').replace(/[\s-]+/g, '_');
  if (k in toolSchemas) return k as ToolName;
  return NAME_ALIASES[k];
}

const NUMERIC_KEYS = new Set(['element', 'x', 'y', 'from_element', 'from_x', 'from_y', 'to_element', 'to_x', 'to_y', 'amount', 'seconds', 'count', 'width', 'height', 'item', 'max_chars']);
const STRING_KEYS = new Set(['text', 'summary', 'question', 'label', 'name', 'combo', 'path', 'reason', 'intent', 'window_id', 'skill_id', 'url', 'find']);
const MODIFIER_ALIASES: Record<string, string> = { control: 'ctrl', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', windows: 'meta', option: 'alt' };
const SENSITIVE_ALIASES: Record<string, DeclaredSensitive> = {
  send: 'send-message', message: 'send-message', sendmessage: 'send-message', send_message: 'send-message',
  remove: 'delete', deletion: 'delete', pay: 'payment', purchase: 'payment', buy: 'payment',
  credential: 'credentials', password: 'credentials', login: 'credentials',
  command: 'shell', terminal: 'shell', post: 'publish', submit: 'publish', settings: 'system-settings', system_settings: 'system-settings', systemsettings: 'system-settings',
};

/** The declared kind, tolerant of case, underscores and synonyms; anything unrecognised means "none". */
export function normalizeSensitive(v: unknown): DeclaredSensitive {
  if (typeof v !== 'string') return 'none';
  const k = v.trim().toLowerCase();
  if ((SENSITIVE_ENUM as readonly string[]).includes(k)) return k as DeclaredSensitive;
  const hy = k.replace(/_/g, '-');
  if ((SENSITIVE_ENUM as readonly string[]).includes(hy)) return hy as DeclaredSensitive;
  return SENSITIVE_ALIASES[k] ?? 'none';
}

function toNumber(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const m = /^\s*[#[(]?\s*(-?\d+(?:\.\d+)?)\s*[\])]?\s*$/.exec(v);
  return m ? Number(m[1]) : v;
}

function toList(v: unknown): unknown {
  if (typeof v === 'string') return v.split(/[+,\s]+/).filter(Boolean);
  return v;
}

function parseLooseJson(raw: string): unknown {
  let s = raw.trim();
  if (!s) return {};
  const fence = /^```[a-z]*\s*([\s\S]*?)\s*```$/i.exec(s);
  if (fence) s = fence[1]!.trim();
  let v: unknown = JSON.parse(s);
  // double-encoded arguments: a JSON string that itself holds the object
  if (typeof v === 'string') v = JSON.parse(v);
  return v;
}

function normalizeObject(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined) continue; // "x": null for an unused optional field
    if (v === '' && !STRING_KEYS.has(k)) continue;
    if (NUMERIC_KEYS.has(k)) out[k] = toNumber(v);
    else if (k === 'until_change' && typeof v === 'string') out[k] = v.trim().toLowerCase() === 'true';
    else if (k === 'sensitive') out[k] = normalizeSensitive(v);
    else if (k === 'button' || k === 'direction' || k === 'shape') {
      const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
      out[k] = s === 'primary' ? 'left' : s === 'secondary' ? 'right' : s;
    } else if (k === 'modifiers') {
      const list = toList(v);
      out[k] = Array.isArray(list) ? list.map((m) => (typeof m === 'string' ? (MODIFIER_ALIASES[m.trim().toLowerCase()] ?? m.trim().toLowerCase()) : m)) : list;
    } else if (k === 'ids' || k === 'args' || k === 'choices') out[k] = typeof v === 'string' ? [v] : v;
    else if (STRING_KEYS.has(k) && (typeof v === 'number' || typeof v === 'boolean')) out[k] = String(v);
    else if (k === 'params' && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, typeof pv === 'string' ? pv : String(pv)]));
    } else if (k === 'items') {
      let items = v;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { /* left invalid */ } }
      if (items && typeof items === 'object' && !Array.isArray(items)) items = [items];
      out[k] = Array.isArray(items) ? items.map((it) => (it && typeof it === 'object' ? normalizeObject(it as Record<string, unknown>) : it)) : items;
    } else out[k] = v;
  }
  return out;
}

function firstOf(o: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}

/** Shape the arguments of `name` the way its schema expects, without inventing any action. */
export function normalizeToolInput(name: ToolName, input: unknown): Record<string, unknown> {
  const obj = input && typeof input === 'object' && !Array.isArray(input) ? { ...(input as Record<string, unknown>) } : {};
  // common wrong field names
  const alias = (to: string, from: string[]) => { if (obj[to] === undefined || obj[to] === null || obj[to] === '') { const v = firstOf(obj, from); if (v !== undefined) obj[to] = v; } };
  if (name === 'done') alias('summary', ['result', 'message', 'text', 'answer', 'output', 'response']);
  if (name === 'ask_user') alias('question', ['message', 'text', 'prompt']);
  if (name === 'type_text') alias('text', ['content', 'string', 'value', 'input']);
  if (name === 'press_key') { alias('combo', ['key', 'keys', 'shortcut']); if (Array.isArray(obj.combo)) obj.combo = obj.combo.join('+'); }
  if (name === 'open_app') alias('name', ['app', 'application', 'app_name']);
  if (name === 'wait') alias('seconds', ['duration', 'time', 'timeout']);
  if (name === 'click' || name === 'move_mouse' || name === 'scroll' || name === 'type_text') alias('element', ['index', 'id', 'mark', 'number']);
  if (name === 'activate_item') alias('item', ['element', 'index', 'id', 'number', 'link']);
  if (name === 'open_url') alias('url', ['address', 'link', 'href']);
  if (name === 'read_page') alias('find', ['query', 'search', 'text']);
  if (name === 'note') alias('text', ['note', 'content', 'finding']);
  const out = normalizeObject(obj);
  if (ACTING_TOOLS.has(name)) {
    out.sensitive = normalizeSensitive(out.sensitive);
    if (typeof out.intent !== 'string' || !out.intent.trim()) out.intent = 'not given';
  }
  if (name === 'wait' && out.seconds === undefined) out.seconds = 1;
  return out;
}

/**
 * Repair for `streamText({ repairToolCall })`: returns the corrected call, or null when it cannot be
 * made valid (the model then gets `describeInvalidCall` as the tool result).
 */
export function repairToolCall(toolName: string, rawInput: string, offered?: readonly string[]): { toolName: ToolName; input: string } | null {
  const name = canonicalToolName(toolName);
  if (!name || (offered && !offered.includes(name))) return null;
  let parsed: unknown;
  try { parsed = parseLooseJson(rawInput); } catch { return null; }
  const res = toolSchemas[name].safeParse(normalizeToolInput(name, parsed));
  return res.success ? { toolName: name, input: JSON.stringify(res.data) } : null;
}

/** What the model reads back when a call is invalid: exactly what was wrong and what to send instead. */
export function describeInvalidCall(toolName: string, rawInput: unknown, offered: readonly string[]): string {
  const list = offered.join(', ');
  const name = canonicalToolName(toolName);
  if (!name || !offered.includes(name)) {
    return `Invalid call to ${toolName}: "${toolName}" is not a tool you can use here. Call one of: ${list}.`;
  }
  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    try { parsed = parseLooseJson(rawInput); } catch { return `Invalid call to ${name}: the arguments were not valid JSON. Send a JSON object${USAGE[name] ? `, for example ${USAGE[name]}` : ''}.`; }
  }
  const res = toolSchemas[name].safeParse(normalizeToolInput(name, parsed));
  if (res.success) return `Invalid call to ${name}. Try again.`;
  const problems = res.error.issues.slice(0, 4).map((i) => {
    const field = i.path.length ? i.path.join('.') : 'arguments';
    return i.code === 'invalid_type' && String((i as { input?: unknown }).input) === 'undefined' ? `${field} is missing` : `${field}: ${i.message}`;
  });
  return `Invalid call to ${name}: ${problems.join('; ')}.${USAGE[name] ? ` Example: ${name} ${USAGE[name]}` : ''}`;
}
