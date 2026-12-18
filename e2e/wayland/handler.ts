/**
 * GNOME Wayland E2E "model": clicks the ALPHA then BETA buttons of e2e/wayland/target.py by image
 * coordinates (screen 1280x800, screenshot max width 1280 → image px = screen px), clicks its text
 * field, types an accented sentence, then `done`. Coordinates avoid the panel (top centre).
 */
/// <reference types="node" />
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MockChatRequest } from '../../packages/core/test/support/mock-llm-server';
import { bySteps, call, currentTask, type Scenario } from '../lib/util';

/** Typed first WITHOUT clicking: proves the panel handed the keyboard focus back to the target. */
export const FIRST = 'Bonjour ';
export const SENTENCE = 'Café déjà vu à Noël, ça marche très bien: 5€ ñ ü ö!';

/** Save the latest screenshot the model received as $OUT/model-<request>.jpg (what the agent saw). */
function saveImage(req: MockChatRequest): void {
  const out = process.env.OUT;
  let url = '';
  for (const m of req.messages) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as Array<{ type?: string; image_url?: { url?: string } | string }>) {
      if (p?.type === 'image_url') url = typeof p.image_url === 'string' ? p.image_url : (p.image_url?.url ?? '');
    }
  }
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!m || !out) return;
  const ext = m[1]!.includes('png') ? 'png' : m[1]!.includes('webp') ? 'webp' : 'jpg';
  writeFileSync(join(out, `model-${req.index}.${ext}`), Buffer.from(m[2]!, 'base64'));
}
/** Also appends each request's current user instruction to $OUT/requests.txt (what the panel sent). */
const seen = <T>(f: (req: MockChatRequest) => T) => (req: MockChatRequest): T => {
  saveImage(req);
  if (process.env.OUT) appendFileSync(join(process.env.OUT, 'requests.txt'), `${req.index}\t${currentTask(req).text.replace(/\n/g, ' ')}\n`);
  return f(req);
};
export const ALPHA = { x: 300, y: 118 };
export const BETA = { x: 1100, y: 118 };
export const FIELD = { x: 300, y: 560 };

const scenario: Scenario = {
  handler: seen(bySteps(
    [
      () => ({ toolCalls: [call('type_text', { text: FIRST })] }),
      () => ({ toolCalls: [call('click', { ...ALPHA })] }),
      () => ({ toolCalls: [call('click', { ...BETA })] }),
      () => ({ toolCalls: [call('click', { ...FIELD })] }),
      () => ({ toolCalls: [call('type_text', { text: SENTENCE })] }),
    ],
    { text: 'Done.', toolCalls: [call('done', { summary: 'Clicked ALPHA and BETA, typed the sentence.' })] },
  )),
};
export default scenario;
