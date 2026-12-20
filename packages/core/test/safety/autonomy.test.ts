import { describe, expect, it } from 'vitest';
import { actionKey, autonomyPatch, autopilotReturnDue, canAlwaysAllow, effectiveAutonomy, skillLevel, userAutonomy } from '../../src/safety/autonomy';
import { commandStep } from '../../src/agent/command-line';

const MIN = 60_000;

describe('autonomy levels', () => {
  it('maps skills onto the three levels', () => {
    expect(skillLevel('confirm-each')).toBe('supervised');
    expect(skillLevel('confirm-sensitive')).toBe('semi');
    expect(skillLevel('autonomous')).toBe('full');
    expect(skillLevel('guide')).toBeNull();
    expect(skillLevel(undefined)).toBeNull();
  });

  it('a skill lowers the level, raises it only when allowed', () => {
    expect(effectiveAutonomy('full', 'confirm-each')).toEqual({ level: 'supervised', source: 'skill', user: 'full' });
    expect(effectiveAutonomy('semi', 'autonomous')).toEqual({ level: 'semi', source: 'user', user: 'semi' });
    expect(effectiveAutonomy('semi', 'autonomous', true)).toEqual({ level: 'full', source: 'skill', user: 'semi' });
    expect(effectiveAutonomy('supervised', 'confirm-sensitive')).toEqual({ level: 'supervised', source: 'user', user: 'supervised' });
    expect(effectiveAutonomy('semi', 'guide')).toEqual({ level: 'semi', source: 'user', user: 'semi' });
  });

  it('turning full autopilot on records its scope and start; turning it off keeps the options', () => {
    const on = autonomyPatch({}, 'full', { now: 1000, scope: 'conversation', conversationId: 'c1', autoReturnMinutes: 30, acknowledged: true });
    expect(on).toMatchObject({ autonomy: 'full', confirm: 'never', fullAutopilot: { scope: 'conversation', conversationId: 'c1', since: 1000, autoReturnMinutes: 30, acknowledged: true, keepBlockList: true } });
    const off = autonomyPatch(on, 'semi', { now: 2000 });
    expect(off.autonomy).toBe('semi');
    expect(off.confirm).toBe('sensitive');
    expect(off.fullAutopilot).toEqual({ acknowledged: true, scope: 'conversation', autoReturnMinutes: 30, keepBlockList: true, questions: 'decide' });
    expect(autonomyPatch({}, 'supervised', { now: 0 }).confirm).toBe('always');
  });

  it('scopes: this task only, this conversation, until turned off', () => {
    const task = { autonomy: 'full' as const, ...autonomyPatch({}, 'full', { now: 0, scope: 'task' }) };
    expect(autopilotReturnDue(task, 'tick', 10)).toBeNull();
    expect(autopilotReturnDue(task, 'task-end', 10)).toBe('task-ended');
    const conv = { ...autonomyPatch({}, 'full', { now: 0, scope: 'conversation', conversationId: 'c1' }) };
    expect(autopilotReturnDue(conv, 'task-end', 10)).toBeNull();
    expect(autopilotReturnDue(conv, 'conversation-end', 10)).toBe('conversation-ended');
    expect(userAutonomy(conv, { now: 10, conversationId: 'c1' })).toBe('full');
    expect(userAutonomy(conv, { now: 10, conversationId: 'c2' })).toBe('semi');
    const forever = autonomyPatch({}, 'full', { now: 0, scope: 'until-off' });
    expect(autopilotReturnDue(forever, 'task-end', 10)).toBeNull();
    expect(autopilotReturnDue(forever, 'conversation-end', 10)).toBeNull();
    expect(userAutonomy(forever, { now: 10 })).toBe('full');
  });

  it('auto-return after a period, whatever the scope', () => {
    const p = autonomyPatch({}, 'full', { now: 0, scope: 'until-off', autoReturnMinutes: 60 });
    expect(userAutonomy(p, { now: 59 * MIN })).toBe('full');
    expect(userAutonomy(p, { now: 60 * MIN })).toBe('semi');
    expect(autopilotReturnDue(p, 'tick', 59 * MIN)).toBeNull();
    expect(autopilotReturnDue(p, 'tick', 61 * MIN)).toBe('time');
  });

  it('a host that only writes the old `confirm` field is obeyed', () => {
    expect(userAutonomy({ autonomy: 'semi', confirm: 'never' }, { now: 0 })).toBe('full');
    expect(userAutonomy({ confirm: 'always' }, { now: 0 })).toBe('supervised');
    expect(userAutonomy({ autonomy: 'supervised', confirm: 'always' }, { now: 0 })).toBe('supervised');
  });

  it('permission keys', () => {
    expect(canAlwaysAllow('shell')).toBe(true);
    expect(canAlwaysAllow('payment')).toBe(false);
    expect(canAlwaysAllow('credentials')).toBe(false);
    expect(actionKey('click')).toBe('action:click');
    expect(actionKey('type_text')).toBe('action:type');
    expect(actionKey('scroll')).toBeNull();
    expect(actionKey('screenshot')).toBeNull();
  });
});

describe('command line followed across calls', () => {
  const term = { app: 'gnome-terminal', windowId: 'w1' };
  it('typing then Enter runs the whole line once', () => {
    const a = commandStep(null, { tool: 'type_text', text: 'ls ', ...term });
    expect(a.context).toMatchObject({ runs: [], typing: 'ls ', terminal: true });
    const b = commandStep(a.next, { tool: 'type_text', text: '~', ...term });
    expect(b.next?.text).toBe('ls ~');
    const c = commandStep(b.next, { tool: 'press_key', combo: 'Enter', ...term });
    expect(c.context).toEqual({ runs: ['ls ~'], terminal: true });
    expect(c.next).toMatchObject({ text: '', known: true });
  });
  it('a typed new line runs what precedes it', () => {
    const s = commandStep(null, { tool: 'type_text', text: 'cd /tmp\nrm -rf x\nls', ...term });
    expect(s.context).toMatchObject({ runs: ['cd /tmp', 'rm -rf x'], typing: 'ls' });
  });
  it('history recall makes the line unknown; Backspace and Ctrl+U edit it', () => {
    const up = commandStep({ text: '', known: true }, { tool: 'press_key', combo: 'Up', ...term });
    expect(up.next?.known).toBe(false);
    expect(commandStep(up.next, { tool: 'press_key', combo: 'Return', ...term }).context).toMatchObject({ unknown: true });
    expect(commandStep({ text: 'lss', known: true }, { tool: 'press_key', combo: 'BackSpace', ...term }).next?.text).toBe('ls');
    expect(commandStep({ text: 'rm -rf x', known: true }, { tool: 'press_key', combo: 'ctrl+u', ...term }).next?.text).toBe('');
  });
  it('a paste of what the agent put in the clipboard is followed', () => {
    const s = commandStep({ text: '', known: true }, { tool: 'press_key', combo: 'ctrl+shift+v', clipboard: 'rm -rf ~/x\n', ...term });
    expect(s.context?.runs).toEqual(['rm -rf ~/x']);
  });
  it('a command typed in a known non-terminal app (GNOME: the snapshot app) is still judged at Enter', () => {
    const t = commandStep(null, { tool: 'type_text', text: 'ls ~', app: 'python3' });
    expect(t.context).toMatchObject({ terminal: false, typing: 'ls ~' });
    expect(commandStep(t.next, { tool: 'press_key', combo: 'Enter', app: 'python3' }).context).toEqual({ runs: ['ls ~'], terminal: false });
  });
  it('a click in the same known window keeps what is on the line; elsewhere it is forgotten', () => {
    const l = { text: 'rm -f x', known: true, windowId: 'w1' };
    expect(commandStep(l, { tool: 'click', app: 'xterm', windowId: 'w1' }).next).toEqual(l);
    expect(commandStep(l, { tool: 'click', app: 'firefox', windowId: 'w2' }).next).toBeNull();
    expect(commandStep(l, { tool: 'click', app: null }).next).toBeNull();
  });
  it('outside a terminal, a search query is not a command', () => {
    const t = commandStep(null, { tool: 'type_text', text: 'Ada Lovelace', app: 'firefox' });
    const e = commandStep(t.next, { tool: 'press_key', combo: 'Enter', app: 'firefox' });
    expect(e.context).toBeUndefined();
  });
  it('the app is unknown (GNOME Wayland): the terminal opened last, or a command-looking text, counts', () => {
    const t = commandStep(null, { tool: 'type_text', text: 'ls ~', app: null, lastOpenedApp: 'Terminal' });
    expect(t.context).toMatchObject({ terminal: true, typing: 'ls ~' });
    const u = commandStep(null, { tool: 'type_text', text: 'ls ~', app: null });
    expect(u.context).toMatchObject({ terminal: false, typing: 'ls ~' });
    expect(commandStep(u.next, { tool: 'press_key', combo: 'Enter', app: null }).context).toEqual({ runs: ['ls ~'], terminal: false });
  });
});
