/// <reference types="node" />
/**
 * Mock LLM runner for the real-app E2E scenarios.
 *
 *   node_modules/.bin/tsx e2e/lib/mock.ts <scenario-module> --out <dir> --data <XDG_DATA_HOME> --config <XDG_CONFIG_HOME>
 *
 * - loads the scenario module (`e2e/handlers/<name>.ts`, see `Scenario` in ./util.ts);
 * - seeds `<data>/dev.opendive.app/settings.json` (plugin-store format) and
 *   `<config>/dev.opendive.app/secrets.json` (OPENDIVE_SECRETS=file backend) unless `seed === false`;
 * - starts the mock OpenAI-compatible server on a free port and writes `<out>/mock.base` (its /v1 URL);
 * - appends one JSON line per chat request to `<out>/chat.jsonl` (what the app sent: system prompt,
 *   tool names, last user text, observation, tool results, the turn answered) and a line per HTTP
 *   request to `<out>/http.log`.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startMockLlm, type MockChatRequest, type MockTurn } from '../../packages/core/test/support/mock-llm-server';
import { API_KEY, SECRET_NAME, currentTask, lastObservation, messageTexts, type Scenario } from './util';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function merge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    const cur = target[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) {
      merge(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else target[k] = v;
  }
}

async function main() {
  const modPath = process.argv[2];
  const out = resolve(arg('out') ?? '.');
  const data = arg('data');
  const config = arg('config');
  if (!modPath) throw new Error('usage: mock.ts <scenario-module> --out dir [--data dir --config dir]');
  mkdirSync(out, { recursive: true });
  const mod = (await import(pathToFileURL(resolve(modPath)).href)) as { default: Scenario };
  const sc = mod.default;

  const mock = await startMockLlm({
    apiKey: API_KEY,
    models: ['agent-model'],
    ...(sc.transcriptionText !== undefined ? { transcriptionText: sc.transcriptionText } : {}),
    ...(sc.latencyMs ? { latencyMs: sc.latencyMs } : {}),
    handler: (req: MockChatRequest): MockTurn | undefined => {
      const turn = sc.handler(req);
      const texts = messageTexts(req);
      const rec = {
        index: req.index,
        model: req.model,
        toolNames: req.toolNames,
        images: req.images.length,
        imageTypes: req.images.map((i) => i.mediaType),
        imageBytes: req.images.map((i) => i.bytes),
        systemText: req.systemText,
        lastUserText: req.lastUserText,
        observation: lastObservation(req),
        task: currentTask(req).text,
        lastToolResult: req.lastToolResult,
        toolResultCount: req.toolResultCount,
        messageCount: texts.length,
        // every message of the request (role: text, cut at 400 characters): what the model really saw
        messageTexts: texts.map((m) => `${m.role}: ${m.text.slice(0, 400)}`),
        turn: turn ?? null,
        at: Date.now(),
      };
      appendFileSync(join(out, 'chat.jsonl'), `${JSON.stringify(rec)}\n`);
      return turn;
    },
  });

  let logged = 0;
  setInterval(() => {
    const rs = mock.requests;
    for (; logged < rs.length; logged++) {
      const r = rs[logged]!;
      appendFileSync(join(out, 'http.log'), `${r.method} ${r.path} auth=${r.authorized}${r.form ? ` form=${JSON.stringify(r.form)}` : ''}\n`);
    }
  }, 150).unref();

  if (data && config && sc.seed !== false) {
    const settings: Record<string, unknown> = {
      general: { language: 'en' },
      onboardingDone: true,
      // The profile has already seen this version: no "OpenDive was updated" strip in every scenario
      // (a scenario that tests the strip sets `lastSeenVersion` itself, e.g. '0.1.0').
      lastSeenVersion: readFileSync(fileURLToPath(new URL('../../VERSION', import.meta.url)), 'utf8').trim(),
      providers: [{ id: 'mock', kind: 'openai-compatible', label: 'Mock server', enabled: true, baseUrl: mock.baseUrl, apiKeyRef: SECRET_NAME }],
      roles: { orchestrator: { providerId: 'mock', model: 'agent-model' } },
      speed: { model: 'default', cursor: 'fast' },
    };
    merge(settings, (sc.settings ?? {}) as Record<string, unknown>);
    // `$MOCK` in a string value is replaced by the server base URL (e.g. an STT provider).
    // `$RELAY` = E2E_RELAY_BASE (the real-OpenAI audio relay of the real-voice scenario).
    const text = JSON.stringify({ settings })
      .split('$MOCK')
      .join(mock.baseUrl)
      .split('$RELAY')
      .join(process.env.E2E_RELAY_BASE ?? '');
    mkdirSync(join(data, 'dev.opendive.app'), { recursive: true });
    writeFileSync(join(data, 'dev.opendive.app', 'settings.json'), text);
    mkdirSync(join(config, 'dev.opendive.app'), { recursive: true });
    writeFileSync(join(config, 'dev.opendive.app', 'secrets.json'), JSON.stringify({ secrets: { [SECRET_NAME]: API_KEY } }), { mode: 0o600 });
  }
  writeFileSync(join(out, 'mock.base'), mock.baseUrl);
  const stop = () => void mock.stop().finally(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
