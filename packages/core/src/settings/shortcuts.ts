import type { ShortcutSettings } from '../contracts/settings';

export interface ShortcutConflict {
  kind: 'duplicate' | 'invalid';
  /** Normalised accelerator (for `invalid`: the raw text). */
  accelerator: string;
  /** Who binds it, e.g. `shortcuts.togglePanel` or `skills.weekly-report`. */
  owners: string[];
}

const MOD_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const;

const MOD_ALIASES: Record<string, string> = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt', altgr: 'alt',
  shift: 'shift',
  cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta', win: 'meta', windows: 'meta',
  // Resolved per platform in `variants`.
  cmdorctrl: 'mod', commandorcontrol: 'mod', cmdorcontrol: 'mod', commandorctrl: 'mod',
};

const KEY_ALIASES: Record<string, string> = {
  esc: 'escape', return: 'enter', spacebar: 'space', ' ': 'space', del: 'delete', ins: 'insert',
  up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright',
  pgup: 'pageup', pgdn: 'pagedown', plus: '+',
};

interface Parsed { mods: Set<string>; key: string }

/** `null` when there is no key or more than one key. */
function parse(acc: string): Parsed | null {
  const parts = acc.split('+').map((p) => p.trim().toLowerCase());
  // "Ctrl++" means Ctrl and the plus key.
  if (parts.length >= 3 && parts[parts.length - 1] === '' && parts[parts.length - 2] === '') {
    parts.pop();
    parts[parts.length - 1] = '+';
  }
  const mods = new Set<string>();
  const keys: string[] = [];
  for (const p of parts) {
    if (p === '') return null;
    const m = MOD_ALIASES[p];
    if (m) mods.add(m);
    else keys.push(KEY_ALIASES[p] ?? p);
  }
  if (keys.length !== 1) return null;
  return { mods, key: keys[0] as string };
}

function format(mods: Set<string>, key: string): string {
  const ordered = ['mod', ...MOD_ORDER].filter((m) => mods.has(m));
  return [...ordered, key].join('+');
}

/** Canonical form, stable across case, modifier order and aliases. `null` when unparseable. */
export function normalizeAccelerator(acc: string): string | null {
  const p = parse(acc);
  return p ? format(p.mods, p.key) : null;
}

/** Concrete accelerators an entry may fire on: `CmdOrCtrl` means Ctrl or Cmd unless the OS is known. */
function variants(p: Parsed, platform?: 'linux' | 'macos' | 'windows'): string[] {
  if (!p.mods.has('mod')) return [format(p.mods, p.key)];
  const base = new Set(p.mods);
  base.delete('mod');
  const asCtrl = new Set(base).add('ctrl');
  const asMeta = new Set(base).add('meta');
  if (platform === 'macos') return [format(asMeta, p.key)];
  if (platform) return [format(asCtrl, p.key)];
  return [format(asCtrl, p.key), format(asMeta, p.key)];
}

/**
 * Report accelerators bound twice (built-in shortcuts and skill hotkeys share one namespace) and
 * unparseable ones. Empty strings mean "unbound" and are ignored. Without `platform`, `CmdOrCtrl`
 * is treated as possibly equal to both Ctrl and Cmd.
 */
export function validateShortcuts(
  shortcuts: Partial<ShortcutSettings>,
  skillHotkeys: Record<string, string> = {},
  platform?: 'linux' | 'macos' | 'windows',
): ShortcutConflict[] {
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(shortcuts)) {
    if (typeof v === 'string') entries.push([`shortcuts.${k}`, v]);
  }
  for (const [id, v] of Object.entries(skillHotkeys)) entries.push([`skills.${id}`, v]);

  const out: ShortcutConflict[] = [];
  const byKey = new Map<string, Set<string>>();
  for (const [owner, raw] of entries) {
    if (raw.trim() === '') continue;
    const p = parse(raw);
    if (!p) {
      out.push({ kind: 'invalid', accelerator: raw, owners: [owner] });
      continue;
    }
    for (const v of variants(p, platform)) {
      if (!byKey.has(v)) byKey.set(v, new Set());
      byKey.get(v)!.add(owner);
    }
  }
  const seen = new Set<string>();
  for (const [acc, owners] of byKey) {
    if (owners.size < 2) continue;
    const sig = [...owners].sort().join('|');
    // CmdOrCtrl clashing on two variants would otherwise be reported twice.
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ kind: 'duplicate', accelerator: acc, owners: [...owners] });
  }
  return out;
}
