import { describe, expect, it } from 'vitest';
import { canonicalToolName, describeInvalidCall, normalizeSensitive, repairToolCall, toolSchemas, toolsForMode } from '../../src/agent/tools';

const OFFERED = toolsForMode('act');
const fixed = (name: string, input: unknown) => {
  const r = repairToolCall(name, typeof input === 'string' ? input : JSON.stringify(input), OFFERED);
  return r ? { name: r.toolName, input: JSON.parse(r.input) as Record<string, unknown> } : null;
};

describe('repairToolCall: tolerant arguments for small models', () => {
  it('coerces numbers written as strings and drops null/empty optional fields', () => {
    expect(fixed('click', { element: '3', x: null, y: '', button: 'Left', count: '2', intent: 'press 3', sensitive: 'none' })).toEqual({
      name: 'click',
      input: { element: 3, button: 'left', count: 2, intent: 'press 3', sensitive: 'none' },
    });
    expect(fixed('click', { element: '[7]', intent: 'x', sensitive: 'none' })?.input.element).toBe(7);
    expect(fixed('click', { element: '#12', intent: 'x', sensitive: 'none' })?.input.element).toBe(12);
  });

  it('a missing or misspelt `sensitive` means none, a missing `intent` is filled; known synonyms are mapped', () => {
    expect(fixed('click', { element: 2 })?.input).toMatchObject({ element: 2, sensitive: 'none', intent: 'not given' });
    expect(fixed('press_key', { combo: 'Enter', intent: 'go', sensitive: 'false' })?.input.sensitive).toBe('none');
    expect(fixed('press_key', { combo: 'Enter', intent: 'go', sensitive: 'Send_Message' })?.input.sensitive).toBe('send-message');
    expect(fixed('type_text', { text: 'pw', intent: 'login', sensitive: 'password' })?.input.sensitive).toBe('credentials');
    expect(normalizeSensitive(undefined)).toBe('none');
    expect(normalizeSensitive('system_settings')).toBe('system-settings');
    expect(normalizeSensitive('something-new')).toBe('none');
  });

  it('never invents the target of an action: a click without element or point stays valid-shaped but empty', () => {
    expect(fixed('click', { intent: 'x', sensitive: 'none' })?.input.element).toBeUndefined();
  });

  it('accepts wrong field names for the common tools', () => {
    expect(fixed('done', { result: 'The sum is 42.' })?.input).toEqual({ summary: 'The sum is 42.' });
    expect(fixed('press_key', { key: 'ctrl+s', intent: 'save', sensitive: 'none' })?.input.combo).toBe('ctrl+s');
    expect(fixed('press_key', { keys: ['ctrl', 'c'], intent: 'copy', sensitive: 'none' })?.input.combo).toBe('ctrl+c');
    expect(fixed('type_text', { content: 'hello', intent: 'write', sensitive: 'none' })?.input.text).toBe('hello');
    expect(fixed('type_text', { text: 42, intent: 'write', sensitive: 'none' })?.input.text).toBe('42');
    expect(fixed('open_app', { app: 'Firefox' })?.input).toMatchObject({ name: 'Firefox', sensitive: 'none' });
    expect(fixed('wait', {})?.input).toEqual({ seconds: 1 });
    expect(fixed('wait', { seconds: '2', until_change: 'true' })?.input).toEqual({ seconds: 2, until_change: true });
  });

  it('handles modifiers, lists, fenced / double-encoded JSON and a lone annotation object', () => {
    expect(fixed('click', { element: 1, modifiers: 'Control+Shift', intent: 'x', sensitive: 'none' })?.input.modifiers).toEqual(['ctrl', 'shift']);
    expect(fixed('done', '```json\n{"summary":"ok"}\n```')?.input).toEqual({ summary: 'ok' });
    expect(fixed('done', JSON.stringify(JSON.stringify({ summary: 'twice' })))?.input).toEqual({ summary: 'twice' });
    expect(fixed('annotate', { items: { shape: 'Circle', element: '2' } })?.input.items).toEqual([{ shape: 'circle', element: 2 }]);
    expect(JSON.parse(repairToolCall('use_skill', '{"skill_id":"x","params":{"n":3}}')!.input).params).toEqual({ n: '3' });
  });

  it('repairs tool names ("Click", "functions.click", "press-key", "finish") but only to tools on offer', () => {
    expect(canonicalToolName('Click')).toBe('click');
    expect(canonicalToolName('functions.type_text')).toBe('type_text');
    expect(canonicalToolName('press-key')).toBe('press_key');
    expect(canonicalToolName('finish')).toBe('done');
    expect(canonicalToolName('rm_rf')).toBeUndefined();
    expect(fixed('Done', { summary: 'ok' })?.name).toBe('done');
    expect(repairToolCall('click', '{"element":1}', toolsForMode('ask'))).toBeNull();
  });

  it('gives up (null) on what cannot be fixed: garbage JSON, wrong types that are not numbers', () => {
    expect(fixed('click', '{not json')).toBeNull();
    expect(fixed('click', { element: 'the equals button', intent: 'x', sensitive: 'none' })).toBeNull();
    expect(fixed('scroll', { direction: 'sideways' })).toBeNull();
  });

  it('every repaired result validates against the strict schema', () => {
    const r = fixed('click', { element: '3' });
    expect(toolSchemas.click.safeParse(r!.input).success).toBe(true);
  });
});

describe('describeInvalidCall: errors the model can act on', () => {
  it('names the unknown tool and lists the tools on offer', () => {
    const m = describeInvalidCall('rm_rf', '{}', OFFERED);
    expect(m).toContain('Invalid call to rm_rf: "rm_rf" is not a tool you can use here');
    expect(m).toContain('click');
    expect(m).toContain('done');
  });

  it('says which field is wrong and quotes a working example', () => {
    const m = describeInvalidCall('click', '{"element":"the equals button","intent":"x","sensitive":"none"}', OFFERED);
    expect(m).toContain('element');
    expect(m).toContain('Example: click {"element": 3');
    expect(describeInvalidCall('done', '{}', OFFERED)).toMatch(/summary is missing.*Example: done/);
  });

  it('reports broken JSON plainly', () => {
    expect(describeInvalidCall('click', '{oops', OFFERED)).toMatch(/not valid JSON.*element/);
  });

  it('does not offer tools of another mode', () => {
    expect(describeInvalidCall('click', '{}', toolsForMode('ask'))).toContain('is not a tool you can use here');
  });
});
