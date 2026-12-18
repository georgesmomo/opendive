/**
 * Scenario 12: a slow calculator task (2.5 s of "model latency" per step), French UI: digits 1–4 are
 * clicked (pointer actions), then "5678" is typed (keyboard only). The first step thinks longer (4 s)
 * so the user's hand can move right after Send before any action.
 */
import { call, currentTask, markOf, type Scenario } from '../lib/util';

const CLICKS = ['1', '2', '3', '4'];

const scenario: Scenario = {
  settings: { general: { language: 'fr' } },
  handler: (req) => {
    const n = currentTask(req).results;
    const first = n === 0 ? 4000 : 2500;
    const d = CLICKS[n];
    if (d !== undefined) return { delayMs: first, toolCalls: [call('click', { element: markOf(req, d, 'button') })] };
    if (n === CLICKS.length) return { delayMs: 2500, toolCalls: [call('type_text', { text: '5678' })] };
    return { delayMs: 500, text: 'All done.', toolCalls: [call('done', { summary: 'Pressed all digits.' })] };
  },
};
export default scenario;
