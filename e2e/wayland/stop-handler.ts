/** Wayland stop scenario: type (the panel yields the focus and becomes non-focusable), then a long wait. */
import { bySteps, call, type Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: bySteps(
    [
      () => ({ toolCalls: [call('type_text', { text: 'x' })] }),
      () => ({ toolCalls: [call('wait', { seconds: 12 })] }),
    ],
    { text: 'Finished waiting.', toolCalls: [call('done', { summary: 'Waited.' })] },
  ),
};
export default scenario;
