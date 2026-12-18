import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@opendive/core';
import { reduceEvents } from './transcript';

const takeoverState = (events: AgentEvent[]) => {
  const s = reduceEvents(events);
  const t = s.items.find((i) => i.kind === 'takeover');
  return t && t.kind === 'takeover' ? t.state : undefined;
};

describe('transcript: takeover card states', () => {
  const paused: AgentEvent[] = [
    { type: 'status', status: 'acting' },
    { type: 'takeover', by: 'mouse' },
    { type: 'status', status: 'paused' },
  ];

  it('stays active while paused', () => {
    expect(takeoverState(paused)).toBe('active');
  });

  it('Resume → the agent continued', () => {
    expect(takeoverState([...paused, { type: 'status', status: 'thinking' }])).toBe('resolved');
  });

  it('Stop while paused → the task was stopped (not "the agent continued")', () => {
    expect(takeoverState([...paused, { type: 'status', status: 'idle', detail: 'stopped' }])).toBe('stopped');
  });

  it('the task ends on its own while paused → ended', () => {
    expect(takeoverState([...paused, { type: 'status', status: 'idle' }])).toBe('ended');
  });
});

describe('transcript: done', () => {
  it('the summary said as a message and in done is shown once', () => {
    const s = reduceEvents([
      { type: 'user-message', id: 'u', text: 'calcule', via: 'text' },
      { type: 'assistant-message', id: 'a1', text: 'Je calcule.' },
      { type: 'assistant-message', id: 'a2', text: 'Résultat : 360.' },
      { type: 'done', summary: 'Résultat : 360.', steps: 2, durationMs: 1000 },
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'done']);
  });
});
