/// <reference types="node" />
/**
 * Prints the size of the system prompt and of every tool definition as sent to the model
 * (chars and a rough token estimate, 1 token ~ 3.6 chars of JSON). Run from packages/core:
 *   npx tsx ../../e2e/real-model/prompt-size.ts
 */
import { buildSystemPrompt } from '../../packages/core/src/agent/prompt';
import { buildToolSet, toolsForMode } from '../../packages/core/src/agent/tools';
import { z } from 'zod';

const sys = buildSystemPrompt({ mode: 'act', nonce: 'abcdef123456', perception: 'a11y-only', now: new Date() });
console.log(`system prompt: ${sys.length} chars (~${Math.round(sys.length / 4)} tok)`);
const names = toolsForMode('act', { skills: false });
const set = buildToolSet(names) as Record<string, { description?: string; inputSchema: unknown }>;
let total = 0;
for (const n of names) {
  const t = set[n]!;
  const schema = z.toJSONSchema(t.inputSchema as z.ZodType, { io: 'input', target: 'draft-7' });
  const json = JSON.stringify({ type: 'function', function: { name: n, description: t.description, parameters: schema } });
  total += json.length;
  console.log(`${n.padEnd(20)} ${String(json.length).padStart(5)} chars`);
}
console.log(`tools total: ${total} chars (~${Math.round(total / 3.6)} tok); tools: ${names.length}`);
