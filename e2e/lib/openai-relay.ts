/**
 * Local relay to the real OpenAI audio endpoints for the real-voice e2e scenario (10).
 *
 *   OPENAI_API_KEY=… tsx e2e/lib/openai-relay.ts --out <dir> [--max 12]
 *
 * The app under test is configured with an OpenAI provider whose base URL is this relay and a dummy
 * key: the app's own STT/TTS code builds the requests (multipart WAV, model ids, PCM streaming);
 * the relay only swaps the Authorization header, so the user's key never enters the sandboxed
 * profile, its files or its logs. Only POST /v1/audio/transcriptions and /v1/audio/speech are
 * forwarded (anything else → 403) and at most `--max` requests (budget guard).
 *
 * Writes `<out>/relay.base`, one line per request to `<out>/relay.log` (path, model, status,
 * sizes, duration; transcription results and API error bodies, never headers), and the audio
 * returned by /audio/speech to `<out>/speech-<n>.<ext>` for a round-trip check.
 */
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = arg('--out');
const max = Number(arg('--max') ?? 12);
const key = process.env.OPENAI_API_KEY;
if (!out) {
  console.error('usage: openai-relay.ts --out <dir> [--max n]');
  process.exit(2);
}
if (!key) {
  console.error('openai-relay: OPENAI_API_KEY is not set');
  process.exit(2);
}
const UPSTREAM = 'https://api.openai.com';
const ALLOWED = new Set(['/v1/audio/transcriptions', '/v1/audio/speech']);
// `--chat`: also relay the agent's chat calls (real model instead of the mock), own budget.
const CHAT = new Set(['/v1/chat/completions', '/v1/responses']);
const chatOn = args.includes('--chat');
const maxChat = Number(arg('--max-chat') ?? 12);
const log = (line: string) => appendFileSync(join(out, 'relay.log'), `${line}\n`);
let count = 0;
let chatCount = 0;
let speechN = 0;
let sttN = 0;

/** The uploaded file of a multipart /audio/transcriptions body (what the app sent to the STT). */
function multipartFile(body: Buffer, type: string): Buffer | null {
  const m = /boundary=([^;]+)/.exec(type);
  if (!m) return null;
  const boundary = Buffer.from(`\r\n--${m[1]!.replace(/^"|"$/g, '')}`);
  const fname = body.indexOf('filename="');
  if (fname < 0) return null;
  const start = body.indexOf('\r\n\r\n', fname);
  if (start < 0) return null;
  const end = body.indexOf(boundary, start + 4);
  return body.subarray(start + 4, end < 0 ? body.length : end);
}

function modelOf(body: Buffer, type: string): string {
  if (type.includes('json')) {
    try {
      return String((JSON.parse(body.toString('utf8')) as { model?: unknown }).model ?? '?');
    } catch {
      return '?';
    }
  }
  const m = /name="model"\r\n\r\n([^\r]*)\r\n/.exec(body.toString('latin1'));
  return m?.[1] ?? '?';
}

function formatOf(body: Buffer, type: string): string {
  if (type.includes('json')) {
    try {
      return String((JSON.parse(body.toString('utf8')) as { response_format?: unknown }).response_format ?? 'mp3');
    } catch {
      return '?';
    }
  }
  const m = /name="response_format"\r\n\r\n([^\r]*)\r\n/.exec(body.toString('latin1'));
  return m?.[1] ?? 'json';
}

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    void (async () => {
      const path = (req.url ?? '').split('?')[0]!;
      const body = Buffer.concat(chunks);
      const type = String(req.headers['content-type'] ?? '');
      const t0 = Date.now();
      const isChat = chatOn && CHAT.has(path);
      if (req.method !== 'POST' || !(ALLOWED.has(path) || isChat)) {
        log(`${req.method} ${path} -> 403 (not relayed)`);
        res.writeHead(403, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'not relayed by the e2e relay' } }));
      }
      if (isChat && ++chatCount > maxChat) {
        log(`${req.method} ${path} -> 429 (relay chat budget of ${maxChat} requests exhausted)`);
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'e2e relay chat budget exhausted' } }));
      }
      if (path.endsWith('/transcriptions')) {
        // Keep the exact audio the app sent, for inspection (rate, channels, level).
        const f = multipartFile(body, type);
        if (f) writeFileSync(join(out, `stt-${++sttN}.wav`), f);
      }
      if (!isChat && ++count > max) {
        log(`${req.method} ${path} -> 429 (relay budget of ${max} requests exhausted)`);
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'e2e relay budget exhausted' } }));
      }
      const model = modelOf(body, type);
      const format = formatOf(body, type);
      try {
        const up = await fetch(`${UPSTREAM}${path}`, { method: 'POST', headers: { 'content-type': type, authorization: `Bearer ${key}` }, body });
        const data = Buffer.from(await up.arrayBuffer());
        const upType = up.headers.get('content-type') ?? 'application/octet-stream';
        let extra = '';
        if (!up.ok) extra = ` error=${data.toString('utf8').slice(0, 400)}`;
        else if (path.endsWith('/transcriptions')) {
          const lang = /name="language"\r\n\r\n([^\r]*)\r\n/.exec(body.toString('latin1'))?.[1] ?? '(none)';
          extra = ` language=${lang} saved=stt-${sttN}.wav result=${data.toString('utf8').slice(0, 400)}`;
        }
        else if (path.endsWith('/completions') || path.endsWith('/responses')) extra = '';
        else {
          speechN++;
          const file = `speech-${speechN}.${format === 'pcm' ? 'pcm' : format}`;
          writeFileSync(join(out, file), data);
          extra = ` saved=${file}`;
        }
        log(`POST ${path} model=${model} format=${format} in=${body.length}B -> ${up.status} ${upType} out=${data.length}B ${Date.now() - t0}ms${extra.replace(/\s+/g, ' ')}`);
        res.writeHead(up.status, { 'content-type': upType });
        res.end(data);
      } catch (e) {
        log(`POST ${path} model=${model} -> network error ${e instanceof Error ? e.message : String(e)}`);
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'relay could not reach OpenAI' } }));
      }
    })();
  });
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  writeFileSync(join(out, 'relay.base'), `http://127.0.0.1:${port}`);
  log(`relay listening on 127.0.0.1:${port} (max ${max} requests)`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
