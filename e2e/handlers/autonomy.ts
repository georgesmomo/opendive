/**
 * Scenario 23 (autonomy levels): commands typed in the mini terminal (e2e/fixtures/mini-terminal.py),
 * the way a model does it: type the command (declared "shell" like the owner's model did), then Enter.
 *   "list my home folder"   → ls ~                      (read-only: never asks)
 *   "delete a", "delete b and c", … → rm -f ~/scratch/<x>  one command per file
 *   "check pwd"             → click Clear, type pwd, Enter (supervised: one card per action)
 *   "clean the scratch folder" → rm -rf ~/scratch, with waits (screenshots of full autopilot)
 *   "slow clicks"           → many clicks on Clear, 1.5 s apart (stop / takeover)
 */
import { call, currentTask, markOf, type Scenario } from '../lib/util';
import type { MockChatRequest, MockTurn } from '../../packages/core/test/support/mock-llm-server';

const typeCmd = (text: string): MockTurn => ({ toolCalls: [call('type_text', { text }, 'shell')] });
const enter = (): MockTurn => ({ toolCalls: [call('press_key', { combo: 'Enter' }, 'shell')] });
const done = (summary: string): MockTurn => ({ text: summary, toolCalls: [call('done', { summary })] });

function plan(task: string, req: MockChatRequest): Array<MockTurn | ((r: MockChatRequest) => MockTurn)> {
  const t = task.toLowerCase();
  if (t.includes('list my home')) return [typeCmd('ls ~'), enter(), done('Listed your home folder.')];
  if (t.includes('check pwd')) return [() => ({ toolCalls: [call('click', { element: markOf(req, 'Clear', 'button') })] }), typeCmd('pwd'), enter(), done('Printed the folder.')];
  if (t.includes('clean the scratch')) return [typeCmd('rm -rf ~/scratch'), { delayMs: 2500, toolCalls: [call('press_key', { combo: 'Enter' }, 'shell')] }, { delayMs: 2500, toolCalls: [call('wait', { seconds: 1 })] }, done('The scratch folder is deleted.')];
  if (t.includes('slow clicks')) {
    const clicks = Array.from({ length: 14 }, () => (r: MockChatRequest) => ({ delayMs: 1500, toolCalls: [call('click', { element: markOf(r, 'Clear', 'button') })] }));
    return [...clicks, done('Clicked many times.')];
  }
  const m = /delete ([a-z](?: and [a-z])*)/.exec(t);
  if (m) {
    const files = m[1]!.split(' and ');
    return [...files.flatMap((f) => [typeCmd(`rm -f ~/scratch/${f}`), enter()]), done(`Deleted ${files.join(', ')}.`)];
  }
  return [done('Nothing to do.')];
}

const scenario: Scenario = {
  handler: (req) => {
    const t = currentTask(req);
    if (/denied/i.test(t.lastResult)) return done('Not deleted: you denied it.');
    const steps = plan(t.text, req);
    const s = steps[t.results] ?? done('Finished.');
    return typeof s === 'function' ? s(req) : s;
  },
};
export default scenario;
