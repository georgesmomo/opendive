/**
 * GNOME Wayland autonomy check "model": types a command into the focused text field of
 * e2e/wayland/target.py (the active app is unknown on GNOME Wayland), then presses Enter, like the
 * owner's session (`ls ~`, declared "shell" by the model).
 *   "list my home folder" → ls ~           (read-only: no card)
 *   "remove the scratch folder" → rm -rf ~/scratch-x   (one card, at Enter)
 */
import { call, currentTask, type Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: (req) => {
    const t = currentTask(req);
    if (/denied/i.test(t.lastResult)) return { text: 'Not removed.', toolCalls: [call('done', { summary: 'Not removed: you denied it.' })] };
    const cmd = /remove/i.test(t.text) ? 'rm -rf ~/scratch-x' : 'ls ~';
    const steps = [
      { toolCalls: [call('type_text', { text: cmd }, 'shell')] },
      { toolCalls: [call('press_key', { combo: 'Enter' }, 'shell')] },
    ];
    return steps[t.results] ?? { text: 'Done.', toolCalls: [call('done', { summary: `Ran ${cmd}.` })] };
  },
};
export default scenario;
