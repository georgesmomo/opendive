/**
 * Following the command line the agent types in a terminal across tool calls, so that typing a
 * command and pressing Enter are judged as ONE decision when the command runs (`ls ~` then Enter:
 * no card; `rm -rf ~/x` then Enter: one card, at Enter, showing the whole command).
 *
 * Pure: `commandStep` says what an action types / runs given the line so far, and what the line is
 * after it. The line outlives a task (a denied command stays typed) and a click in the same window.
 * Limits (documented): the agent assumes it types into an empty prompt after opening a terminal,
 * Ctrl+C / Ctrl+U, or a click where the window is unknown (GNOME Wayland) or another window; text
 * typed there by the user is unknown to it. History recall (Up, Ctrl+R) makes the line unknown, and
 * Enter on an unknown line in a terminal asks (semi-autopilot) as an unknown command.
 */
import { isSubmitKey, isTerminalApp, type CommandLineContext } from '../safety/sensitivity';
import { looksLikeShellCommand } from '../safety/shell';

export interface CommandLine {
  /** What the agent has typed on the line since it was last empty. */
  text: string;
  /** False when OpenDive cannot know the line (history recall, a paste it did not write). */
  known: boolean;
  /** Window the line belongs to (when the desktop reports it). */
  windowId?: string;
  /** The line as it was approved together with its typing (supervised): its Enter needs no second card. */
  approved?: string;
}

export interface CommandAction {
  tool: string;
  text?: string;
  combo?: string;
  /** type_text / click with an element or a point: the agent clicks somewhere first. */
  clicksFirst?: boolean;
  /** The app the action lands in (null: unknown, GNOME Wayland). */
  app: string | null;
  windowId?: string;
  /** The app the agent opened last in this task (stands in for an unknown active app). */
  lastOpenedApp?: string;
  /** What the agent last wrote to the clipboard in this task (followed into a paste). */
  clipboard?: string;
}

export interface CommandStep {
  /** For the safety rules (type_text / press_key only). */
  context?: CommandLineContext;
  /** The line after the action has run. */
  next: CommandLine | null;
}

const sameKnownWindow = (line: CommandLine | null, a: CommandAction): boolean =>
  !!line && !!line.windowId && !!a.windowId && line.windowId === a.windowId;

const empty = (windowId?: string): CommandLine => ({ text: '', known: true, ...(windowId ? { windowId } : {}) });

function norm(combo: string): string {
  return combo.toLowerCase().replace(/\s+/g, '').replace(/control\+/g, 'ctrl+').replace(/cmdorctrl\+/g, 'ctrl+').replace(/return$/, 'enter');
}

export function commandStep(line: CommandLine | null, a: CommandAction): CommandStep {
  const terminal = isTerminalApp(a.app) || (!a.app && isTerminalApp(a.lastOpenedApp));
  // a line belongs to its window: another window starts from nothing known
  const same = (l: CommandLine | null) => (l && (!l.windowId || !a.windowId || l.windowId === a.windowId) ? l : null);
  switch (a.tool) {
    case 'open_app':
      return { next: empty() };
    // A click in the SAME window (known on both sides) does not clear the prompt: what was left on the
    // line (a denied command) is still there. Anywhere else, or where windows are unknown, nothing is known.
    case 'click':
      return { next: sameKnownWindow(line, a) ? line : null };
    case 'drag': case 'focus_window': case 'activate_item': case 'open_url':
      return { next: null };
    case 'type_text': {
      const base = a.clicksFirst ? (sameKnownWindow(line, a) ? line : null) : same(line);
      const start = base ?? empty(a.windowId);
      const full = start.text + (a.text ?? '');
      const parts = full.split(/\r\n|\r|\n/);
      const last = parts.pop() ?? '';
      // A command-looking text is judged when it runs (Enter), whatever the app: outside a terminal,
      // Enter only counts it when it is destructive (a run dialog), see detectSensitivity.
      const shellish = terminal || parts.some(looksLikeShellCommand) || looksLikeShellCommand(last);
      const runs = parts.filter((p) => terminal || looksLikeShellCommand(p));
      const unknown = !start.known && parts.length > 0;
      const ctx: CommandLineContext = { runs, terminal, ...(shellish ? { typing: last } : {}), ...(unknown ? { unknown: true } : {}) };
      const next: CommandLine = { text: last, known: start.known || parts.length > 0, ...(a.windowId ? { windowId: a.windowId } : {}) };
      return { context: runs.length || shellish || unknown ? ctx : { runs: [], terminal }, next };
    }
    case 'press_key': {
      const combo = norm(a.combo ?? '');
      const base = same(line);
      if (isSubmitKey(combo)) {
        const after = empty(a.windowId);
        if (base && base.known) {
          const shellish = terminal || looksLikeShellCommand(base.text);
          if (!shellish) return { next: after };
          // an empty line runs nothing, but it is still the command line's Enter (not a "Run" button)
          return { context: { runs: [base.text], terminal }, next: after };
        }
        if (terminal) return { context: { runs: [], unknown: true, terminal }, next: after };
        return { next: after };
      }
      if (/^(ctrl\+c|ctrl\+u|escape|esc|ctrl\+shift\+t|ctrl\+t|ctrl\+shift\+n|ctrl\+l)$/.test(combo)) {
        // Ctrl+L clears the screen, not the line
        if (combo === 'ctrl+l') return { next: base };
        return { next: empty(a.windowId) };
      }
      if (/^(up|down|arrowup|arrowdown|ctrl\+r|ctrl\+p|ctrl\+n|pageup|pagedown|alt\+\.)$/.test(combo)) {
        return { next: { text: base?.text ?? '', known: false, ...(a.windowId ? { windowId: a.windowId } : {}) } };
      }
      if (/^(ctrl\+v|ctrl\+shift\+v|shift\+insert|cmd\+v|meta\+v)$/.test(combo)) {
        const pasted = a.clipboard;
        if (pasted === undefined || !base) return { next: { text: base?.text ?? '', known: false } };
        // a pasted new line runs like a typed one: judge it as typing
        const step = commandStep(base, { ...a, tool: 'type_text', text: pasted });
        return { ...(step.context && (step.context.runs.length || step.context.unknown) ? { context: step.context } : {}), next: step.next };
      }
      if (combo === 'backspace') return { next: base ? { ...base, text: base.text.slice(0, -1) } : null };
      if (combo === 'ctrl+w' || combo === 'ctrl+backspace' || combo === 'alt+backspace') {
        return { next: base ? { ...base, text: base.text.replace(/\S+\s*$/, '') } : null };
      }
      if (combo === 'space') return { next: base ? { ...base, text: `${base.text} ` } : null };
      if (combo.length === 1) return { next: base ? { ...base, text: base.text + combo } : null };
      // Tab completion, cursor keys, modifiers…: the words typed so far still decide what runs
      return { next: base };
    }
    default:
      return { next: line };
  }
}
