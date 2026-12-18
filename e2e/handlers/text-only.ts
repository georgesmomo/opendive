/** Scenarios 5 and 6: the model only answers in text (ask mode / read-only skill). */
import type { Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: () => ({ text: 'You have a calculator open on the screen. It shows a basic keypad and an empty display.' }),
};
export default scenario;
