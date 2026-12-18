/// <reference types="node" />
/** Helpers shared by the E2E scenario handlers (the "model" side of the scenarios). */
import type { MockChatRequest, MockToolCall, MockTurn } from '../../packages/core/test/support/mock-llm-server';

export const API_KEY = 'sk-e2e-secret';
export const SECRET_NAME = 'mock-api-key';

export interface Scenario {
  /** Patch merged into the seeded settings (`{ settings: … }` of the store file). */
  settings?: Record<string, unknown>;
  /** false: do not seed settings/secrets (first-run scenario). */
  seed?: boolean;
  transcriptionText?: string;
  latencyMs?: number;
  /** The scripted "model": one call per chat completion request. */
  handler: (req: MockChatRequest) => MockTurn | undefined;
}

/** Tool call; acting tools need `intent` and `sensitive`. */
export function call(name: string, input: Record<string, unknown> = {}, sensitive = 'none'): MockToolCall {
  const acting = ['click', 'type_text', 'press_key', 'scroll', 'drag', 'move_mouse', 'open_app', 'focus_window', 'write_clipboard'].includes(name);
  return { name, arguments: acting ? { intent: `e2e ${name}`, sensitive, ...input } : input };
}

export function messageTexts(req: MockChatRequest): Array<{ role: string; text: string }> {
  return req.messages.map((m) => {
    const c = m.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) text = c.map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : '')).join('\n');
    return { role: String(m.role), text };
  });
}

/** Latest observation (user message starting with "Observation") the model received. */
export function lastObservation(req: MockChatRequest): string {
  const users = messageTexts(req).filter((m) => m.role === 'user');
  for (let i = users.length - 1; i >= 0; i--) if (users[i]!.text.startsWith('Observation')) return users[i]!.text;
  return '';
}

/** Mark number of the element `[n] role "name"` in the latest observation. */
export function markOf(req: MockChatRequest, name: string, role?: string): number {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\[(\\d+)\\] ${role ?? '[\\w ]+'} "${esc}"`);
  const m = re.exec(lastObservation(req));
  if (!m) throw new Error(`No element "${name}" in the observation:\n${lastObservation(req)}`);
  return Number(m[1]);
}

/** Last real user instruction (not an observation) and how many tool results came after it. */
export function currentTask(req: MockChatRequest): { text: string; results: number; lastResult: string } {
  const msgs = messageTexts(req);
  let idx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]!.role === 'user' && !msgs[i]!.text.startsWith('Observation')) { idx = i; break; }
  }
  const after = msgs.slice(idx + 1).filter((m) => m.role === 'tool');
  return { text: idx >= 0 ? msgs[idx]!.text : '', results: after.length, lastResult: after.length ? after[after.length - 1]!.text : '' };
}

/** Plays `steps[req.toolResultCount]`; past the end → `done`. */
export function bySteps(steps: Array<(req: MockChatRequest) => MockTurn>, final: MockTurn = { toolCalls: [call('done', { summary: 'Finished.' })] }) {
  return (req: MockChatRequest): MockTurn => (steps[req.toolResultCount] ? steps[req.toolResultCount]!(req) : final);
}
