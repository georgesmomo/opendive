import { afterEach, describe, expect, it } from 'vitest';
import { insertIntoField, registerTypeAheadSink, resetTypeAheadForTests, typedText } from './typeahead';

const key = (target: EventTarget, k: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};

afterEach(() => {
  resetTypeAheadForTests();
  document.body.innerHTML = '';
});

describe('panel type-ahead', () => {
  it('printable keys typed on a button go to the sink; keys in a text field, shortcuts and Space on a button do not', () => {
    document.body.innerHTML = '<button id="b">Hide conversation</button><textarea id="t"></textarea>';
    const got: string[] = [];
    registerTypeAheadSink((s) => (got.push(s), true));
    const b = document.getElementById('b')!;
    const e = key(b, 'h');
    expect(e.defaultPrevented).toBe(true);
    key(b, 'é');
    key(b, ' '); // presses the button
    key(b, 'n', { ctrlKey: true }); // Ctrl+N: new conversation
    key(b, 'Escape');
    key(document.getElementById('t')!, 'x'); // already in the text field
    key(document.body, ' '); // Space on the page body: typed
    expect(got).toEqual(['h', 'é', ' ']);
  });

  it('a sink that refuses a key (Y / N for a confirmation card) leaves it alone', () => {
    registerTypeAheadSink(() => false);
    expect(key(document.body, 'y').defaultPrevented).toBe(false);
  });

  it('keys buffered by index.html before the interface was up are handed over once', () => {
    window.__odEarlyKeys = { text: 'bonjour', on: true };
    const got: string[] = [];
    registerTypeAheadSink((s) => (got.push(s), true));
    expect(got).toEqual(['bonjour']);
    expect(window.__odEarlyKeys).toMatchObject({ text: '', on: false });
  });

  it('insertIntoField types at the caret and fires an input event (React sees it)', () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const t = document.getElementById('t') as HTMLTextAreaElement;
    t.value = 'ab';
    let inputs = 0;
    t.addEventListener('input', () => inputs++);
    insertIntoField(t, 'c');
    expect(t.value).toBe('abc');
    expect(document.activeElement).toBe(t);
    expect(inputs).toBe(1);
  });

  it('typedText ignores dead keys and composition', () => {
    const base = { ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false, target: document.body };
    expect(typedText({ ...base, key: 'Dead' })).toBeNull();
    expect(typedText({ ...base, key: 'a', isComposing: true })).toBeNull();
    expect(typedText({ ...base, key: 'a' })).toBe('a');
  });
});
