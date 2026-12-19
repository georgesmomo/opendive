/**
 * Scenario 22 (every shipped language in the real app): a scripted model with a priced model id (the
 * step line shows a cost), so the panel can be seen running (step / cost / time, Pause, Stop), finished
 * (done card with steps and cost) and asking for an approval, in each language.
 *
 *   SLOW     six slow steps (1.5 s each), then `done`
 *   CONFIRM  a sensitive clipboard write (approval card), then `done`
 */
import { call, currentTask, type Scenario } from '../lib/util';

const scenario: Scenario = {
  settings: { general: { language: 'en', languageSet: true }, roles: { orchestrator: { providerId: 'mock', model: 'gpt-5.4-mini' } } },
  handler: (req) => {
    const t = currentTask(req);
    const usage = { promptTokens: 2400, completionTokens: 60 };
    if (/CONFIRM/.test(t.text)) {
      // a clipboard write (not aimed at a window: the agent never acts on OpenDive's own panel)
      if (t.results === 0) return { usage, toolCalls: [call('write_clipboard', { text: 'OpenDive' }, 'delete')] };
      return { usage, toolCalls: [call('done', { summary: 'OK' })] };
    }
    if (/SLOW/.test(t.text)) {
      if (t.results < 6) return { usage, delayMs: 1500, toolCalls: [call('wait', { seconds: 0.2 })] };
      return { usage, text: 'OK.', toolCalls: [call('done', { summary: 'OK' })] };
    }
    return { usage, text: 'OK.', toolCalls: [call('done', { summary: 'OK' })] };
  },
};
export default scenario;
