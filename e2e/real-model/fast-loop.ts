/// <reference types="node" />
/**
 * Fast loop with a REAL model: real router + real agent session on the fake in-memory platform
 * (a calculator whose buttons update a display), pointed at an Ollama server. No GUI.
 *
 *   cd packages/core && MODEL=qwen3-4t EFFORT=none npx tsx ../../e2e/real-model/fast-loop.ts
 *
 * Env: BASE (default http://127.0.0.1:11435/v1), MODEL, EFFORT (none|low|medium|high|unset),
 *      TASK, MODE (act|ask), MAXSTEPS, OUT (jsonl log path), TIMEOUT_S (default 900).
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { createAgentSession } from '../../packages/core/src/agent/session';
import { createLlmRouter } from '../../packages/core/src/llm/router';
import { defaultSettings } from '../../packages/core/src/settings/defaults';
import { createFakePlatform, type FakeNodeSpec } from '../../packages/core/src/testing/fake-platform';
import type { ReasoningEffort } from '../../packages/core/src/contracts/settings';

const BASE = process.env.BASE ?? 'http://127.0.0.1:11435/v1';
/** `openai` = the real OpenAI API with OPENAI_API_KEY from the environment; default: Ollama at BASE. */
const PROVIDER = process.env.PROVIDER ?? 'ollama';
const MODEL = process.env.MODEL ?? 'qwen3-4t';
const EFFORT = process.env.EFFORT && process.env.EFFORT !== 'unset' ? (process.env.EFFORT as ReasoningEffort) : undefined;
const TASK = process.env.TASK ?? 'compute 12 + 30';
const MODE = (process.env.MODE ?? 'act') as 'act' | 'ask';
const MAXSTEPS = Number(process.env.MAXSTEPS ?? 14);
const OUT = process.env.OUT ?? '/tmp/fast-loop.jsonl';
const TIMEOUT_S = Number(process.env.TIMEOUT_S ?? 900);
writeFileSync(OUT, '');
const log = (o: Record<string, unknown>) => { appendFileSync(OUT, `${JSON.stringify(o)}\n`); };

// ── fake calculator ──
const nodes: FakeNodeSpec[] = [];
nodes.push({ id: 'display', role: 'textbox', name: 'Display', value: '0', bounds: { x: 120, y: 140, width: 300, height: 50 } });
const rows = [['7', '8', '9', '+'], ['4', '5', '6', '-'], ['1', '2', '3', '×'], ['0', '.', '=', 'C']];
rows.forEach((r, ri) => r.forEach((label, ci) => nodes.push({ id: `b${label}`, role: 'button', name: label, bounds: { x: 120 + ci * 75, y: 210 + ri * 55, width: 70, height: 50 } })));

// NONODES=1: a terminal-like window without any accessibility node (typing task).
if (process.env.NONODES) nodes.length = 0;
const t0 = Date.now();
let clock = 1_800_000_000_000;
const platform = createFakePlatform({
  now: () => clock,
  fetch: async (input, init) => {
    const started = Date.now();
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    let req: any = {};
    try { req = JSON.parse(bodyText); } catch { /* not json */ }
    const res = await fetch(input, init);
    const clone = res.clone();
    void clone.text().then((txt) => {
      let content = '', reasoning = '';
      const toolCalls: Record<number, { name: string; args: string }> = {};
      let usage: unknown;
      if (!res.ok) log({ kind: 'http-error', status: res.status, body: txt.slice(0, 1500) });
      for (const line of txt.split('\n')) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        try {
          const j = JSON.parse(line.slice(5));
          // OpenAI Responses API stream
          if (j.type === 'response.output_text.delta') content += j.delta ?? '';
          if (j.type === 'response.output_item.done' && j.item?.type === 'function_call') toolCalls[Object.keys(toolCalls).length] = { name: j.item.name, args: j.item.arguments };
          if (j.type === 'response.completed' || j.type === 'response.incomplete' || j.type === 'response.failed') usage = { ...(j.response?.usage ?? {}), status: j.response?.status, error: j.response?.error, incomplete: j.response?.incomplete_details };
          const d = j.choices?.[0]?.delta ?? {};
          if (d.content) content += d.content;
          if (d.reasoning) reasoning += d.reasoning;
          if (d.reasoning_content) reasoning += d.reasoning_content;
          for (const tc of d.tool_calls ?? []) {
            const e = (toolCalls[tc.index ?? 0] ??= { name: '', args: '' });
            if (tc.function?.name) e.name += tc.function.name;
            if (tc.function?.arguments) e.args += tc.function.arguments;
          }
          if (j.usage) usage = j.usage;
        } catch { /* ignore */ }
      }
      const lastUser = [...(req.messages ?? req.input ?? [])].reverse().find((m: any) => m.role === 'user' || m.role === 'tool' || m.type === 'function_call_output');
      log({ kind: 'http', status: res.status, lastMsg: JSON.stringify(lastUser?.content ?? lastUser?.output ?? '').slice(0, 1500), url: String(input), ms: Date.now() - started, reqBytes: bodyText.length, reasoning_effort: req.reasoning_effort ?? req.reasoning, extraKeys: Object.keys(req).filter((k) => !['model', 'messages', 'input', 'tools', 'stream', 'stream_options'].includes(k)), extra: Object.fromEntries(Object.entries(req).filter(([k]) => !['messages', 'input', 'tools', 'instructions'].includes(k))), nMessages: req.messages?.length, nTools: req.tools?.length, toolsBytes: JSON.stringify(req.tools ?? []).length, systemBytes: String(req.messages?.[0]?.content ?? '').length, usage, content, reasoning: reasoning.slice(0, 1500), reasoningChars: reasoning.length, toolCalls: Object.values(toolCalls) });
    });
    return res;
  },
});
const win = platform.desktop.addWindow({ app: 'gnome-calculator', title: 'Calculator', bounds: { x: 100, y: 100, width: 340, height: 360 }, focused: true, nodes });
void win;
let expr = '';
const show = () => platform.desktop.updateNode('display', { value: expr === '' ? '0' : expr });
platform.desktop.onAction(({ action, node }) => {
  if (action.type !== 'click' || !node) return;
  const l = node.name;
  if (l === 'C') expr = '';
  else if (l === '=') { try { expr = String(Function(`"use strict";return (${expr.replace(/×/g, '*')})`)()); } catch { expr = 'Error'; } }
  else if (['+', '-', '×'].includes(l)) expr += ` ${l} `;
  else if (node.role === 'button') expr += l;
  show();
});

const settings = defaultSettings();
settings.general.language = 'en';
settings.onboardingDone = true;
if (PROVIDER === 'openai') {
  // Key from the environment (scratchpad with-openai-key.sh), kept in memory only.
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY is not set');
  platform.secretValues.set('openai-key', key);
  settings.providers = [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'openai-key' }];
  settings.roles.orchestrator = { providerId: 'openai', model: MODEL, ...(EFFORT ? { reasoningEffort: EFFORT } : {}) };
  settings.budget.sessionUsd = Number(process.env.BUDGET_USD ?? 0.5);
} else {
  settings.providers = [{ id: 'ollama', kind: 'ollama', label: 'Ollama', enabled: true, baseUrl: BASE }];
  settings.roles.orchestrator = { providerId: 'ollama', model: MODEL, ...(EFFORT ? { reasoningEffort: EFFORT } : {}) };
}
settings.safety.maxStepsPerTask = MAXSTEPS;
settings.speed.cursor = 'instant';
settings.voice.enabled = false;
settings.safety.confirm = 'never';
if (process.env.MAXNODES) settings.perception.maxNodes = Number(process.env.MAXNODES);

const router = createLlmRouter({ getProviders: () => settings.providers, secrets: platform.secrets, fetch: platform.fetch });
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  clock += Math.max(0, ms);
  const t = setTimeout(res, 0);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
});
const session = createAgentSession({
  platform, router, getSettings: () => settings, now: () => clock, sleep,
  options: { settle: { intervalMs: 1, timeoutMs: 20 }, waitPollMs: 5 },
});
let stepStart = Date.now();
session.on((e) => {
  const rec: Record<string, unknown> = { kind: 'event', at: Math.round((Date.now() - t0) / 1000), type: e.type };
  if (e.type === 'assistant-delta' || e.type === 'frame') return;
  if (e.type === 'tool-call') { rec.call = { name: e.call.name, input: e.call.input, summary: e.call.summary }; rec.stepMs = Date.now() - stepStart; }
  else if (e.type === 'tool-result') { rec.ok = e.ok; rec.summary = e.summary; stepStart = Date.now(); }
  else if (e.type === 'usage') rec.usage = e.usage;
  else Object.assign(rec, e);
  log(rec);
  console.log(`[${rec.at}s] ${e.type} ${JSON.stringify(rec.call ?? rec.summary ?? (e as any).text ?? (e as any).message ?? (e as any).reason ?? '')}`);
});

const timer = setTimeout(() => { console.log('TIMEOUT'); log({ kind: 'timeout' }); void session.stop(); setTimeout(() => process.exit(2), 2000); }, TIMEOUT_S * 1000);
session.mode = MODE;
await session.send(TASK);
clearTimeout(timer);
const display = platform.desktop.node('display')?.value;
log({ kind: 'result', display, seconds: Math.round((Date.now() - t0) / 1000), actions: platform.desktop.actions.map((a) => a.action) });
console.log(`DISPLAY=${display} total=${Math.round((Date.now() - t0) / 1000)}s`);
process.exit(0);
