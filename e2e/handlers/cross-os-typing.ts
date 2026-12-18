/// <reference types="node" />
/**
 * Cross-OS scenario (Windows / macOS runners, e2e/cross-os/e2e_task.py): click into the target text
 * window, type an ASCII line, press Enter, type an accented line. The target window is placed by the
 * harness so that its text area covers the screen point at fractions E2E_CLICK_FX / E2E_CLICK_FY
 * (default 0.5 / 0.5); the click is sent in pixels of the screenshot the app sent, as a model would.
 */
import { bySteps, call, lastObservation, type Scenario } from '../lib/util';
import type { MockChatRequest } from '../../packages/core/test/support/mock-llm-server';

export const ASCII = 'Hello world 123';
export const ACCENTS = 'Café déjà vu, ça marche: 5€ ñ ü ö';

function clickPoint(req: MockChatRequest): { x: number; y: number } {
  const m = /Screenshot(?: size)?: (\d+)x(\d+) px/.exec(lastObservation(req)) ?? /Screenshot(?: size)?: (\d+)x(\d+) px/.exec(JSON.stringify(req.messages));
  const w = m ? Number(m[1]) : 1280;
  const h = m ? Number(m[2]) : 720;
  const fx = Number(process.env.E2E_CLICK_FX ?? '0.5');
  const fy = Number(process.env.E2E_CLICK_FY ?? '0.5');
  return { x: Math.round(w * fx), y: Math.round(h * fy) };
}

const scenario: Scenario = {
  handler: bySteps(
    [
      (req) => ({ toolCalls: [call('click', clickPoint(req))] }),
      () => ({ toolCalls: [call('type_text', { text: ASCII })] }),
      () => ({ toolCalls: [call('press_key', { combo: 'Enter' })] }),
      () => ({ toolCalls: [call('type_text', { text: ACCENTS })] }),
    ],
    { text: 'Typed.', toolCalls: [call('done', { summary: 'Typed both lines.' })] },
  ),
};
export default scenario;
