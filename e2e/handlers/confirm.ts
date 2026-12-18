/** Scenario 3: click calculator button "7" declared sensitive "send-message"; report what happened. */
import { call, currentTask, markOf, type Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: (req) => {
    const t = currentTask(req);
    if (t.results === 0) return { toolCalls: [call('click', { element: markOf(req, '7', 'button') }, 'send-message')] };
    if (/denied/i.test(t.lastResult)) return { text: 'ok, not clicking.', toolCalls: [call('done', { summary: 'The user denied the click on 7.' })] };
    return { text: 'clicked.', toolCalls: [call('done', { summary: 'Clicked 7.' })] };
  },
};
export default scenario;
