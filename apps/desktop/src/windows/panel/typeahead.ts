/**
 * Type-ahead for the panel: what the user types while the keyboard focus is somewhere in the panel
 * but NOT in a text field (a header button just clicked, the page body right after the panel was
 * shown, the interface still booting) goes to the composer instead of being lost.
 *
 *  - Before the interface is up, `index.html` buffers the printable keys of the panel window in
 *    `window.__odEarlyKeys` (the bundle is not loaded yet). The first sink takes that buffer over.
 *  - Afterwards one capture-phase `keydown` listener (installed with the first sink) hands each
 *    printable key typed outside a text field to the sink (the composer), which inserts it and
 *    takes the focus, so the following keys land in the text field natively.
 *  - A sink may refuse a key (returns false): Y / N answer a pending confirmation, the voice mode has
 *    no text field. Space on a button still presses the button.
 */

export type TypeAheadSink = (text: string) => boolean;

interface EarlyKeys {
  text: string;
  on: boolean;
}

declare global {
  interface Window {
    __odEarlyKeys?: EarlyKeys;
  }
}

const isEditable = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** A control that Space / Enter operate (Space typed there must keep pressing it). */
const isControl = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || el === document.body || el === document.documentElement) return false;
  return el.tagName === 'BUTTON' || el.tagName === 'A' || !!el.getAttribute?.('role');
};

/** The printable text a key press produces outside a text field, or null when it is not one. */
export function typedText(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing' | 'defaultPrevented' | 'target'>): string | null {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.key.length !== 1 && !/^\p{L}\p{M}*$/u.test(e.key)) return null;
  if (isEditable(e.target)) return null;
  if (e.key === ' ' && isControl(e.target)) return null;
  return e.key;
}

let sink: TypeAheadSink | null = null;
let installed = false;

function onKeyDown(e: KeyboardEvent): void {
  if (!sink) return;
  const s = typedText(e);
  if (s === null) return;
  if (sink(s)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** Keys buffered before the interface was ready (and stop buffering). */
export function takeEarlyKeys(win: Window = window): string {
  const q = win.__odEarlyKeys;
  if (!q) return '';
  q.on = false;
  const t = q.text;
  q.text = '';
  return t;
}

/**
 * The composer registers itself; returns the unregister function. The keys buffered during the
 * boot are handed over at once.
 */
export function registerTypeAheadSink(s: TypeAheadSink, win: Window = window): () => void {
  sink = s;
  if (!installed) {
    installed = true;
    win.addEventListener('keydown', onKeyDown, true);
  }
  const early = takeEarlyKeys(win);
  if (early) s(early);
  return () => {
    if (sink === s) sink = null;
  };
}

/**
 * Insert `text` at the caret of a React-controlled text field as if typed: through the editing
 * command when the engine has it (undo works, React sees an input event), else by the native value
 * setter + an `input` event.
 */
export function insertIntoField(el: HTMLTextAreaElement | HTMLInputElement, text: string): void {
  if (document.activeElement !== el) el.focus();
  const end = el.value.length;
  if (el.selectionStart === null || document.activeElement !== el) el.setSelectionRange(end, end);
  let done: boolean;
  try {
    done = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
  } catch {
    done = false;
  }
  if (done) return;
  const start = el.selectionStart ?? end;
  const stop = el.selectionEnd ?? end;
  const next = el.value.slice(0, start) + text + el.value.slice(stop);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, next);
  el.setSelectionRange(start + text.length, start + text.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Tests only. */
export function resetTypeAheadForTests(win: Window = window): void {
  if (installed) win.removeEventListener('keydown', onKeyDown, true);
  installed = false;
  sink = null;
  delete win.__odEarlyKeys;
}
