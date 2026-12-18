/** Error recovery: the provider fails (HTTP 500) for the first task, then works for the next one. */
import { call, currentTask, type Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: (req) => {
    if (currentTask(req).text.includes('fail')) return { error: { status: 500, message: 'backend exploded' } };
    return { text: 'All good now.', toolCalls: [call('done', { summary: 'Recovered.' })] };
  },
};
export default scenario;
