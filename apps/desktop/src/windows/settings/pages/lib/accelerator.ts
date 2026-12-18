/** Turns a keyboard event into a Tauri accelerator ("Ctrl+Shift+Space") for the shortcut recorder. */

const CODE_NAMES: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace',
  Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Backquote: '`',
};

const MODIFIER_CODES = /^(Control|Shift|Alt|Meta|OS|AltGraph)(Left|Right)?$/;

export interface KeyLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** `null` while only modifiers are held (keep listening), otherwise the accelerator. */
export function acceleratorFromEvent(e: KeyLike): string | null {
  if (MODIFIER_CODES.test(e.code) || ['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(e.key)) return null;
  let key: string | undefined = CODE_NAMES[e.code];
  if (!key) {
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (/^Numpad\d$/.test(e.code)) key = `Num${e.code.slice(6)}`;
    else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
    else if (e.key.length === 1) key = e.key.toUpperCase();
  }
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');
  parts.push(key);
  return parts.join('+');
}

/** Function keys may be bound alone; everything else needs a modifier to avoid hijacking typing. */
export function isAcceptableAccelerator(acc: string): boolean {
  const parts = acc.split('+');
  if (parts.length > 1) return true;
  return /^F\d{1,2}$/.test(parts[0] ?? '');
}

/** The id -> accelerator map handed to `platform.system.setShortcuts`. Skill hotkeys use `skill:<id>`. */
export function shortcutMap(shortcuts: object, skillHotkeys: Record<string, string>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(shortcuts)) if (typeof v === 'string' && v.trim()) map[k] = v.trim();
  for (const [id, v] of Object.entries(skillHotkeys)) if (v.trim()) map[`skill:${id}`] = v.trim();
  return map;
}
