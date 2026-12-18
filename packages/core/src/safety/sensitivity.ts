/**
 * Rule-based sensitivity detectors: a backstop for the `sensitive` field the model declares.
 * They look at the target element (role/name/states), typed text, key combos and launched apps.
 */
import type { SensitiveKind } from '../contracts/settings';
import { appMatches } from './apps';

export const SENSITIVE_KINDS: readonly SensitiveKind[] = [
  'send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings',
];

/** Kinds that still need confirmation under the `autonomous` skill autonomy. */
export const HARD_SENSITIVE_KINDS: readonly SensitiveKind[] = ['payment', 'credentials', 'delete', 'install', 'shell'];

export interface TargetElement { role: string; name: string; states: string[]; value?: string }

export interface SensitivityContext {
  tool: string;
  declared?: SensitiveKind | 'none';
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

const TERMINAL_APPS = ['terminal', 'gnome-terminal', 'konsole', 'xterm', 'iterm2', 'iterm', 'alacritty', 'kitty', 'wezterm', 'tilix', 'terminator', 'powershell', 'pwsh', 'cmd', 'windowsterminal', 'wt', 'ptyxis', 'foot', 'xfce4-terminal'];
const SETTINGS_APPS = ['gnome-control-center', 'systemsettings', 'system settings', 'system preferences', 'settings', 'control panel', 'control', 'regedit', 'gpedit', 'mmc', 'services'];
const DANGEROUS_SHELL = /(^|[\s;&|])(sudo|su|rm\s+-[a-z]*[rf]|mkfs|dd\s+if=|chmod\s+(-r\s+)?777|chown\s+-r|shutdown|reboot|format\s+[a-z]:|del\s+\/[sq]|rd\s+\/s|reg\s+(add|delete))\b|curl[^|\n]*\|\s*(sudo\s+)?(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|iex\s*\(|invoke-expression/i;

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
    if (!found.has(kind)) found.set(kind, { kind, reason, source });
  };
  if (ctx.declared && ctx.declared !== 'none') add(ctx.declared, 'declared by the model', 'model');

  const t = ctx.tool;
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
    const text = ctx.text ?? '';
    const inTerminal = !!ctx.app && TERMINAL_APPS.some((a) => appMatches(ctx.app!, a));
    if (DANGEROUS_SHELL.test(text)) add('shell', 'the text looks like a dangerous shell command', 'rule');
    else if (inTerminal && /\n|\r/.test(text)) add('shell', 'running a command in a terminal', 'rule');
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
    if ((key === 'enter' || key === 'return') && ctx.app && TERMINAL_APPS.some((a) => appMatches(ctx.app!, a))) {
      add('shell', 'runs the command typed in a terminal', 'rule');
    }
  }
  if (t === 'open_app' && ctx.appToOpen) {
    const name = normalizeLabel(ctx.appToOpen);
    if (SETTINGS_APPS.some((a) => appMatches(name, a))) add('system-settings', 'opens system settings', 'rule');
    if (/\.(msi|dmg|pkg|deb|rpm|appimage)$|(^|[^a-z])(setup|installer|install)([^a-z]|$)/i.test(name)) add('install', 'launches an installer', 'rule');
  }
  return [...found.values()];
}
