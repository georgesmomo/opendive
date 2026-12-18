/** Scenario 2: type into the focused xterm (`cat > file`): an ASCII line, then an accented line, Enter, Ctrl+D. */
import { bySteps, call, type Scenario } from '../lib/util';

export const ASCII = 'Hello world 123';
export const ACCENTS = 'Café déjà vu, ça marche: 5€ ñ ü ö';

const scenario: Scenario = {
  handler: bySteps([
    () => ({ toolCalls: [call('type_text', { text: ASCII })] }),
    () => ({ toolCalls: [call('press_key', { combo: 'Enter' })] }),
    () => ({ toolCalls: [call('type_text', { text: ACCENTS })] }),
    () => ({ toolCalls: [call('press_key', { combo: 'Enter' })] }),
    () => ({ toolCalls: [call('press_key', { combo: 'ctrl+d' })] }),
  ], { text: 'Typed.', toolCalls: [call('done', { summary: 'Typed both lines.' })] }),
};
export default scenario;
