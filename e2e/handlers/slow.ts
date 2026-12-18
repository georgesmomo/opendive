/** Scenario 4: a slow multi-step task (2.5 s of "model latency" per step) clicking calculator digits. */
import { call, currentTask, markOf, type Scenario } from '../lib/util';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8'];

const scenario: Scenario = {
  // scenario 04 checks the manual Resume path (the automatic resume is scenario 12's)
  settings: { safety: { takeoverAutoResume: false } },
  handler: (req) => {
    const t = currentTask(req);
    const d = DIGITS[t.results];
    if (d === undefined) return { delayMs: 500, text: 'All done.', toolCalls: [call('done', { summary: 'Pressed all digits.' })] };
    return { delayMs: 2500, toolCalls: [call('click', { element: markOf(req, d, 'button') })] };
  },
};
export default scenario;
