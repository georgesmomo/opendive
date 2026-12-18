/// <reference types="node" />
/**
 * CLI around the mock OpenAI-compatible server, for headless end-to-end runs of the desktop app.
 *
 *   npx tsx packages/core/test/support/mock-llm-cli.ts --port 8787 --script script.json
 *
 * Options:
 *   --port <n>        listen port (default 8787; 0 = random)
 *   --host <addr>     bind address (default 127.0.0.1)
 *   --script <file>   JSON script, format documented at the top of mock-llm-server.ts
 *   --api-key <key>   enforce this key (overrides the script's apiKey)
 *   --latency <ms>    extra latency per response (overrides the script's latencyMs)
 *   --quiet           do not log requests
 * Point the app at `http://127.0.0.1:8787/v1` with provider kind "openai-compatible".
 */
import { readFileSync } from 'node:fs';
import { startMockFromScript, type MockScript } from './mock-llm-server';

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: mock-llm-cli.ts [--port 8787] [--host 127.0.0.1] [--script file.json] [--api-key key] [--latency ms] [--quiet]');
    return;
  }
  const script: MockScript = typeof args.script === 'string' ? (JSON.parse(readFileSync(args.script, 'utf8')) as MockScript) : {};
  if (typeof args['api-key'] === 'string') script.apiKey = args['api-key'];
  if (typeof args.latency === 'string') script.latencyMs = Number(args.latency);

  const port = typeof args.port === 'string' ? Number(args.port) : 8787;
  const host = typeof args.host === 'string' ? args.host : '127.0.0.1';
  const mock = await startMockFromScript(script, { port, host });
  console.log(`mock LLM listening on ${mock.baseUrl}${script.apiKey ? ' (key required)' : ''}`);

  if (!args.quiet) {
    let seen = 0;
    setInterval(() => {
      for (; seen < mock.requests.length; seen++) {
        const r = mock.requests[seen];
        if (!r) continue;
        const extra = r.chat ? ` model=${r.chat.model} stream=${r.chat.stream} tools=${r.chat.toolNames.length} images=${r.chat.images.length}` : '';
        console.log(`${new Date(r.at).toISOString()} ${r.method} ${r.path}${r.authorized ? '' : ' [401]'}${extra}`);
      }
    }, 100).unref();
  }

  const stop = () => {
    void mock.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
