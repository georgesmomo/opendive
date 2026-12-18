/** Scenario 16: on a French desktop the model asks for the calculator by its French name. */
import { bySteps, call, type Scenario } from '../lib/util';

const scenario: Scenario = {
  handler: bySteps(
    [() => ({ toolCalls: [call('open_app', { name: 'Calculatrice' })] })],
    { text: 'Ouverte.', toolCalls: [call('done', { summary: 'Calculatrice ouverte.' })] },
  ),
};
export default scenario;
