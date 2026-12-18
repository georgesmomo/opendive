#!/usr/bin/env node
/**
 * Local forwarding proxy to the real OpenAI API, for real-model runs of the app in the X11 sandbox.
 *
 * The sandboxed app only sees a placeholder key (file secrets backend); this proxy replaces the
 * Authorization header with OPENAI_API_KEY from ITS environment, so the real key is never written to
 * disk, logged, or given to the app. It also enforces a call budget and logs one line per call
 * (model, status, duration, token usage, tool calls, provider error text) for the run report.
 *
 *   scratchpad/with-openai-key.sh node e2e/real-model/openai-proxy.mjs --port 18931 --log out/proxy.jsonl --max-calls 40
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const PORT = Number(arg('port', '18931'));
const LOG = arg('log', '/tmp/openai-proxy.jsonl');
const MAX_CALLS = Number(arg('max-calls', '40'));
const UPSTREAM = 'https://api.openai.com';
/** Optional directory receiving one JSON per model call (request without image data + summary). */
const DUMP = arg('dump', '');
const KEY = process.env.OPENAI_API_KEY;
if (!KEY) {
  console.error('OPENAI_API_KEY is not set');
  process.exit(2);
}
writeFileSync(LOG, '');
let calls = 0;
const log = (o) => appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);

/** Usage / tool calls / errors out of an SSE (Responses or Chat Completions) or JSON body. */
function summarize(text) {
  const out = { toolCalls: [], text: '' };
  const take = (j) => {
    if (!j || typeof j !== 'object') return;
    if (j.type === 'response.output_text.delta') out.text += j.delta ?? '';
    if (j.type === 'response.output_item.done' && j.item?.type === 'function_call') out.toolCalls.push(`${j.item.name}(${j.item.arguments})`);
    if (j.response?.usage) out.usage = j.response.usage;
    if (j.response?.status) out.status = j.response.status;
    if (j.response?.incomplete_details) out.incomplete = j.response.incomplete_details;
    if (j.usage) out.usage = j.usage;
    if (j.error) out.error = j.error;
    const d = j.choices?.[0]?.delta;
    if (d?.content) out.text += d.content;
  };
  if (text.trimStart().startsWith('{')) {
    try {
      take(JSON.parse(text));
    } catch {
      /* not JSON */
    }
  } else {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      try {
        take(JSON.parse(line.slice(5)));
      } catch {
        /* partial line */
      }
    }
  }
  out.text = out.text.slice(0, 400);
  return out;
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const path = req.url ?? '/';
  const isModelCall = req.method === 'POST' && /\/(responses|chat\/completions)$/.test(path);
  let reqJson = {};
  try {
    reqJson = body.length ? JSON.parse(body.toString('utf8')) : {};
  } catch {
    /* not JSON */
  }
  if (isModelCall && ++calls > MAX_CALLS) {
    log({ path, model: reqJson.model, blocked: 'call budget exhausted' });
    res.writeHead(429, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Test proxy: call budget of ${MAX_CALLS} exhausted.`, type: 'insufficient_quota', code: 'insufficient_quota' } }));
    return;
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (['host', 'authorization', 'content-length', 'connection', 'accept-encoding'].includes(k)) continue;
    headers[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  headers.authorization = `Bearer ${KEY}`;
  const t0 = Date.now();
  let up;
  try {
    up = await fetch(`${UPSTREAM}${path}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : body });
  } catch (e) {
    log({ path, model: reqJson.model, networkError: String(e) });
    res.writeHead(502);
    res.end();
    return;
  }
  const outHeaders = {};
  up.headers.forEach((v, k) => {
    if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) outHeaders[k] = v;
  });
  res.writeHead(up.status, outHeaders);
  let captured = '';
  if (up.body) {
    const stream = Readable.fromWeb(up.body);
    stream.on('data', (c) => {
      if (captured.length < 4_000_000) captured += c.toString('utf8');
      res.write(c);
    });
    await new Promise((r) => stream.on('end', r).on('error', r));
  }
  res.end();
  const entry = { path, status: up.status, ms: Date.now() - t0 };
  if (isModelCall && DUMP) {
    // What the model was sent, images replaced by their size (debugging prompts / element lists).
    const strip = (v) => (typeof v === 'string' && v.length > 2000 && /^(data:|[A-Za-z0-9+/]{2000})/.test(v) ? `<${v.length} chars of image data>` : v);
    const walk = (v) => (Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : strip(v));
    writeFileSync(`${DUMP}/call-${calls}.json`, JSON.stringify({ request: walk(reqJson), response: summarize(captured) }, null, 1));
    // The newest screenshot of the request as an image file: what the model actually looked at.
    const images = [];
    const findImages = (v) => {
      if (typeof v === 'string') {
        const m = /^data:image\/([a-z]+);base64,(.+)$/s.exec(v);
        if (m) images.push(m);
      } else if (Array.isArray(v)) v.forEach(findImages);
      else if (v && typeof v === 'object') Object.values(v).forEach(findImages);
    };
    findImages(reqJson.input ?? reqJson.messages);
    const last = images.at(-1);
    if (last) writeFileSync(`${DUMP}/call-${calls}.${last[1] === 'jpeg' ? 'jpg' : last[1]}`, Buffer.from(last[2], 'base64'));
  }
  if (isModelCall) {
    const params =Object.fromEntries(Object.entries(reqJson).filter(([k]) => !['input', 'messages', 'tools', 'instructions'].includes(k)));
    Object.assign(entry, { call: calls, params, nTools: reqJson.tools?.length ?? 0, reqBytes: body.length, ...summarize(captured) });
  } else if (up.status >= 400) {
    entry.body = captured.slice(0, 500);
  }
  log(entry);
}).listen(PORT, '127.0.0.1', () => console.log(`openai proxy on http://127.0.0.1:${PORT} (max ${MAX_CALLS} model calls)`));
