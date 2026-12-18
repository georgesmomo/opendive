/** Scenario 1: click "12 + 30 =" in gnome-calculator by mark numbers, then finish. */
import { bySteps, call, markOf, type Scenario } from '../lib/util';

const KEYS = ['1', '2', '+', '3', '0', '='];

const scenario: Scenario = {
  handler: bySteps(
    KEYS.map((k) => (req) => ({ toolCalls: [call('click', { element: markOf(req, k, 'button') })] })),
    { text: 'Computed it.', toolCalls: [call('done', { summary: '12 + 30 = 42.' })] },
  ),
};
export default scenario;
