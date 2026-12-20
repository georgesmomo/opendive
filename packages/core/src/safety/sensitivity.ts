/**
 * Rule-based sensitivity detectors: a backstop for the `sensitive` field the model declares.
 * They look at the target element (role/name/states), typed text, key combos and launched apps.
 */
import type { SensitiveKind } from '../contracts/settings';
import { appMatches } from './apps';
import { classifyShellCommand, looksLikeShellCommand } from './shell';

export const SENSITIVE_KINDS: readonly SensitiveKind[] = [
  'send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings',
];

/** Kinds that still need confirmation under the `autonomous` skill autonomy. */
export const HARD_SENSITIVE_KINDS: readonly SensitiveKind[] = ['payment', 'credentials', 'delete', 'install', 'shell'];

export interface TargetElement { role: string; name: string; states: string[]; value?: string }

/**
 * The command line(s) an action types or runs, followed by the session across calls: typing a
 * command and pressing Enter are ONE decision, taken when the command runs.
 */
export interface CommandLineContext {
  /** Lines this action runs: the line submitted by Enter, or the lines a typed text ends with a new line. */
  runs: string[];
  /** The line being typed is a command line (terminal, or shell-like text where the app is unknown): nothing runs until Enter. */
  typing?: string;
  /** Enter submits a line OpenDive could not follow (recalled from history, typed by the user…). */
  unknown?: boolean;
  /** The target is (very probably) a terminal. */
  terminal: boolean;
}

export interface SensitivityContext {
  tool: string;
  declared?: SensitiveKind | 'none';
  /** Command line context (type_text / press_key); derived from `text` and `app` when absent. */
  commands?: CommandLineContext;
  /** Element under the click / the element typed into. */
  target?: TargetElement;
  /** Focused element (for key presses / typing without an explicit target). */
  focused?: TargetElement;
  /** App receiving the action. */
  app?: string | null;
  /** type_text */
  text?: string;
  /** press_key */
  combo?: string;
  /** open_app */
  appToOpen?: string;
}

export interface SensitivityFinding { kind: SensitiveKind; reason: string; source: 'model' | 'rule' }

/** Lower-case, accents stripped, whitespace collapsed. */
export function normalizeLabel(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Action words per kind, several languages (accent-free, lower-case). Multi-word entries are phrases. */
const ACTION_WORDS: Array<[SensitiveKind, string[]]> = [
  ['send-message', ['send', 'send now', 'send message', 'envoyer', 'enviar', 'senden', 'absenden', 'invia', 'inviare', 'verzenden', 'versturen', 'wyslij', 'отправить', '发送', '送信', '보내기']],
  ['delete', ['delete', 'remove', 'erase', 'discard', 'trash', 'move to trash', 'empty trash', 'delete permanently', 'permanently delete', 'supprimer', 'effacer', 'vider la corbeille', 'eliminar', 'borrar', 'loschen', 'entfernen', 'elimina', 'eliminare', 'cancella', 'verwijderen', 'excluir', 'apagar', 'удалить', '删除', '削除', '삭제']],
  ['payment', ['pay', 'pay now', 'buy', 'buy now', 'purchase', 'checkout', 'check out', 'place order', 'order now', 'confirm order', 'confirm payment', 'complete purchase', 'subscribe', 'payer', 'acheter', 'commander', 'valider la commande', 'confirmer le paiement', 'paiement', 'pagar', 'comprar', 'bezahlen', 'kaufen', 'jetzt kaufen', 'kostenpflichtig bestellen', 'zahlungspflichtig bestellen', 'paga', 'acquista', 'compra', 'betalen', 'kopen', 'оплатить', '购买', '支付', '付款', '購入', '支払']],
  ['publish', ['publish', 'post', 'tweet', 'share', 'submit', 'publier', 'poster', 'partager', 'soumettre', 'publicar', 'compartir', 'veroffentlichen', 'posten', 'teilen', 'pubblica', 'condividi', 'publiceren', 'delen', 'опубликовать', '发布', '投稿', '게시']],
  ['install', ['install', 'install now', 'installer', 'instalar', 'installieren', 'installa', 'installeren', 'установить', '安装', 'インストール', '설치', 'uninstall', 'desinstaller', 'desinstalar', 'deinstallieren']],
  ['system-settings', ['factory reset', 'reset to factory', 'reinitialiser', 'restablecer', 'zurucksetzen', 'turn off firewall', 'disable firewall', 'format disk', 'erase disk']],
];

const CLICKABLE_ROLES = new Set(['button', 'push button', 'pushbutton', 'link', 'menuitem', 'menu item', 'toggle button', 'togglebutton', 'splitbutton', 'listitem', 'list item', 'option', 'tab', 'image', 'img', '']);

const CREDENTIAL_WORDS = ['password', 'passphrase', 'passcode', 'mot de passe', 'contrasena', 'passwort', 'kennwort', 'senha', 'parola', 'wachtwoord', 'пароль', '密码', 'パスワード', 'pin', 'one-time code', 'verification code', '2fa', 'otp', 'code de verification'];
const CARD_WORDS = ['card number', 'numero de carte', 'cvv', 'cvc', 'security code', 'iban', 'kartennummer', 'numero de tarjeta'];

const TERMINAL_APPS = ['terminal', 'gnome-terminal', 'gnome-terminal-server', 'konsole', 'xterm', 'uxterm', 'iterm2', 'iterm', 'alacritty', 'kitty', 'wezterm', 'tilix', 'terminator', 'powershell', 'pwsh', 'cmd', 'windowsterminal', 'wt', 'ptyxis', 'foot', 'xfce4-terminal', 'mate-terminal', 'lxterminal', 'qterminal', 'terminology', 'urxvt', 'rxvt', 'st', 'console', 'kgx', 'blackbox', 'warp', 'hyper', 'tabby', 'guake', 'yakuake', 'tilda', 'cool-retro-term'];
const SETTINGS_APPS = ['gnome-control-center', 'systemsettings', 'system settings', 'system preferences', 'settings', 'control panel', 'control', 'regedit', 'gpedit', 'mmc', 'services'];

/** The app is a terminal emulator (by its name or one of its words: "Terminal", "org.gnome.Console"). */
export function isTerminalApp(app: string | null | undefined): boolean {
  if (!app) return false;
  const n = normalizeLabel(app).replace(/^org\.[a-z0-9]+\./, '');
  return TERMINAL_APPS.some((a) => appMatches(n, a));
}

/** Kinds a shell command must reach to ask outside a terminal (an editor that happens to receive a command). */
const SEVERE_OUTSIDE_TERMINAL: readonly SensitiveKind[] = ['delete', 'install', 'system-settings', 'publish', 'send-message'];
/** Kinds the model may declare for a command line; the shell classifier decides instead of them. */
const SHELL_DECLARED: readonly SensitiveKind[] = ['shell', 'delete', 'install', 'system-settings'];
const ENTER_KEYS = new Set(['enter', 'return', 'kp_enter', 'kpenter', 'numpadenter', 'ctrl+m', 'ctrl+j']);

/** The combo submits a line (Enter, Return, keypad Enter, Ctrl+M / Ctrl+J in a terminal). */
export function isSubmitKey(combo: string): boolean {
  const c = combo.toLowerCase().replace(/\s+/g, '').replace(/^control\+/, 'ctrl+');
  return ENTER_KEYS.has(c);
}

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Phrase match with word boundaries for latin scripts, plain inclusion for CJK. */
export function containsWord(label: string, word: string): boolean {
  if (/[^\p{Script=Latin}\p{Script=Common}\s-]/u.test(word)) return label.includes(word);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(word)}($|[^\\p{L}\\p{N}])`, 'u').test(label);
}

/** Action kinds suggested by an element label (button "Send", link "Supprimer", …). */
export function classifyActionLabel(label: string): SensitiveKind[] {
  const l = normalizeLabel(label);
  if (!l) return [];
  const out: SensitiveKind[] = [];
  for (const [kind, words] of ACTION_WORDS) {
    if (words.some((w) => containsWord(l, w))) out.push(kind);
  }
  return out;
}

export function isPasswordField(el: TargetElement | undefined): boolean {
  if (!el) return false;
  const role = el.role.toLowerCase();
  if (role === 'password' || role === 'passwordtext' || role === 'password text' || role === 'secure text field') return true;
  if (el.states.some((s) => s === 'protected' || s === 'password' || s === 'secure')) return true;
  const editable = ['textbox', 'entry', 'text', 'textfield', 'text field', 'searchbox', 'spinbutton', 'combobox'].includes(role) || el.states.includes('editable');
  return editable && CREDENTIAL_WORDS.some((w) => containsWord(normalizeLabel(el.name), w));
}

export function isPaymentField(el: TargetElement | undefined): boolean {
  if (!el) return false;
  return CARD_WORDS.some((w) => containsWord(normalizeLabel(el.name), w));
}

/** Destructive / sending key combos. */
export function classifyKeyCombo(combo: string): { kind: SensitiveKind; reason: string } | null {
  const parts = combo.toLowerCase().replace(/\s+/g, '').split('+').map((p) => (p === 'cmd' || p === 'command' || p === 'super' || p === 'win' ? 'meta' : p === 'control' ? 'ctrl' : p === 'option' ? 'alt' : p === 'del' ? 'delete' : p === 'return' ? 'enter' : p));
  const has = (k: string) => parts.includes(k);
  const key = parts[parts.length - 1] ?? '';
  if (has('ctrl') && has('alt') && key === 'delete') return { kind: 'system-settings', reason: 'Ctrl+Alt+Delete opens the system security screen' };
  if (key === 'delete' && has('shift')) return { kind: 'delete', reason: 'Shift+Delete deletes permanently' };
  if (key === 'backspace' && has('meta')) return { kind: 'delete', reason: 'Cmd+Backspace moves to trash' };
  if (key === 'enter' && (has('ctrl') || has('meta') || has('cmdorctrl'))) return { kind: 'send-message', reason: `${combo} usually sends the message` };
  return null;
}

/**
 * Combine the model's declaration with rule-based detection. Returns every kind found (deduped).
 */
export function detectSensitivity(ctx: SensitivityContext): SensitivityFinding[] {
  const found = new Map<SensitiveKind, SensitivityFinding>();
  const add = (kind: SensitiveKind, reason: string, source: 'model' | 'rule') => {
    const prev = found.get(kind);
    // a rule's reason says more than "declared by the model"
    if (!prev || (prev.source === 'model' && source === 'rule')) found.set(kind, { kind, reason, source });
  };
  const t = ctx.tool;
  const cmd = t === 'type_text' || t === 'press_key' ? (ctx.commands ?? deriveCommands(ctx)) : undefined;
  // Shell context: the command line is judged by the classifier when it runs, whatever the model declared.
  const shellContext = !!cmd && (cmd.typing !== undefined || cmd.runs.length > 0 || cmd.unknown === true);
  if (cmd) {
    for (const line of cmd.runs) {
      if (!line.trim()) continue;
      if (!cmd.terminal && !looksLikeShellCommand(line)) continue;
      const v = classifyShellCommand(line);
      if (v.readOnly || !v.kind) continue;
      if (!cmd.terminal && !SEVERE_OUTSIDE_TERMINAL.includes(v.kind)) continue;
      add(v.kind, `runs “${clip(line)}”: ${v.reason}`, 'rule');
    }
    if (cmd.unknown && cmd.terminal) add('shell', 'runs a command line OpenDive could not follow (recalled from history or typed by someone else)', 'rule');
  }
  if (ctx.declared && ctx.declared !== 'none' && !(shellContext && SHELL_DECLARED.includes(ctx.declared))) add(ctx.declared, 'declared by the model', 'model');

  if (t === 'click' && ctx.target) {
    const role = ctx.target.role.toLowerCase();
    if (CLICKABLE_ROLES.has(role) || !['textbox', 'entry', 'text', 'label', 'statictext', 'static text', 'heading', 'paragraph'].includes(role)) {
      for (const kind of classifyActionLabel(ctx.target.name)) add(kind, `target ${role || 'element'} "${ctx.target.name.slice(0, 60)}"`, 'rule');
    }
  }
  if (t === 'type_text') {
    const el = ctx.target ?? ctx.focused;
    if (isPasswordField(el)) add('credentials', 'typing into a password field', 'rule');
    if (isPaymentField(el)) add('payment', 'typing payment card details', 'rule');
  }
  if (t === 'press_key' && ctx.combo) {
    const k = classifyKeyCombo(ctx.combo);
    if (k) add(k.kind, k.reason, 'rule');
    const key = ctx.combo.toLowerCase().split('+').pop() ?? '';
    if ((key === 'enter' || key === 'return' || key === 'space') && ctx.focused) {
      const role = ctx.focused.role.toLowerCase();
      if (CLICKABLE_ROLES.has(role) && role !== '') {
        for (const kind of classifyActionLabel(ctx.focused.name)) add(kind, `activates focused ${role} "${ctx.focused.name.slice(0, 60)}"`, 'rule');
      }
    }
  }
  if (t === 'open_app' && ctx.appToOpen) {
    const name = normalizeLabel(ctx.appToOpen);
    if (SETTINGS_APPS.some((a) => appMatches(name, a))) add('system-settings', 'opens system settings', 'rule');
    if (/\.(msi|dmg|pkg|deb|rpm|appimage)$|(^|[^a-z])(setup|installer|install)([^a-z]|$)/i.test(name)) add('install', 'launches an installer', 'rule');
  }
  return [...found.values()];
}

/**
 * Command line context of a single call when the session gave none (tests, other hosts): the lines
 * a typed text ends with a new line run; Enter in a terminal runs a line nobody followed.
 */
function deriveCommands(ctx: SensitivityContext): CommandLineContext | undefined {
  const terminal = isTerminalApp(ctx.app);
  if (ctx.tool === 'type_text') {
    const parts = (ctx.text ?? '').split(/\r\n|\r|\n/);
    const last = parts.pop() ?? '';
    const shellish = terminal || parts.some((p) => looksLikeShellCommand(p)) || looksLikeShellCommand(last);
    if (!shellish) return undefined;
    return { runs: parts, terminal, ...(terminal || looksLikeShellCommand(last) ? { typing: last } : {}) };
  }
  if (ctx.tool === 'press_key' && ctx.combo && isSubmitKey(ctx.combo) && terminal) return { runs: [], unknown: true, terminal };
  return undefined;
}
