/** Scenario 4: a slow multi-step task (2.5 s of "model latency" per step) clicking calculator digits. */
import type { MockChatRequest } from '../../packages/core/test/support/mock-llm-server';
import { call, markOf, messageTexts, type Scenario } from '../lib/util';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8'];

/** Tool results since the user's latest request. OpenDive's own notes ("[OpenDive] …", the progress
 *  check that the calculator's near-identical screens trigger) are not a new request: counting from
 *  them made the mock start again at "1" and never finish. */
function resultsInTask(req: MockChatRequest): number {
  const msgs = messageTexts(req);
  let idx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role === 'user' && !m.text.startsWith('Observation') && !m.text.startsWith('[OpenDive')) { idx = i; break; }
  }
  return msgs.slice(idx + 1).filter((m) => m.role === 'tool').length;
}

const scenario: Scenario = {
  // scenario 04 checks the manual Resume path (the automatic resume is scenario 12's)
  settings: { safety: { takeoverAutoResume: false } },
  handler: (req) => {
    const d = DIGITS[resultsInTask(req)];
    if (d === undefined) return { delayMs: 500, text: 'All done.', toolCalls: [call('done', { summary: 'Pressed all digits.' })] };
    return { delayMs: 2500, toolCalls: [call('click', { element: markOf(req, d, 'button') })] };
  },
};
export default scenario;
