/** Scenario 7: first run, nothing seeded. The mock only has to serve /v1/models and answer a chat. */
import type { Scenario } from '../lib/util';

const scenario: Scenario = {
  seed: false,
  handler: () => ({ text: 'Hello from the mock model.' }),
};
export default scenario;
