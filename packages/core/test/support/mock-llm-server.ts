/// <reference types="node" />
/**
 * Mock OpenAI-compatible LLM server (Node `http`, zero dependencies) for unit and headless e2e tests.
 *
 * Endpoints (all also served without the `/v1` prefix):
 *   POST /v1/chat/completions       stream and non-stream, streamed tool_calls deltas, final usage chunk
 *   GET  /v1/models                 OpenAI-style model list
 *   POST /v1/audio/transcriptions   multipart in, `{ "text": <transcriptionText> }` out
 *   POST /v1/audio/speech           JSON in, a short valid 16-bit mono WAV out
 *   anything in `routes`            custom payloads (e.g. "GET /api/tags" for an Ollama-shaped server)
 *
 * ── Library usage ─────────────────────────────────────────────────────────────────────────────────
 *   const mock = await startMockLlm({ apiKey: 'sk-test' });
 *   mock.queue({ text: 'Hello' });                                   // canned turns, consumed in order
 *   mock.queue({ toolCalls: [{ name: 'click', arguments: { x: 1, y: 2 } }] });
 *   mock.setHandler((req) => req.lastToolResult?.includes('done') ? { text: 'finished' } : undefined);
 *   mock.baseUrl                                                      // "http://127.0.0.1:PORT/v1"
 *   mock.requests / mock.chatRequests                                 // recorded for assertions
 *   await mock.stop();
 * Turn selection per chat request: 1. queued turns (FIFO)  2. handler (if it returns a turn)
 * 3. `defaultTurn` (default: { text: "mock response" }).
 *
 * ── Turn ──────────────────────────────────────────────────────────────────────────────────────────
 *   {
 *     "text": "assistant text",                   optional
 *     "reasoning": "chain of thought text",       optional, streamed as `reasoning_content`
 *     "toolCalls": [{ "name": "click", "arguments": { "x": 1 }, "id": "call_1" }],   optional (id auto)
 *     "finishReason": "stop" | "tool_calls" | "length",   default: tool_calls if toolCalls else stop
 *     "usage": { "promptTokens": 10, "completionTokens": 5 },   default: ~chars/4
 *     "delayMs": 50,                              wait before answering (injected latency)
 *     "chunkDelayMs": 5,                          wait between SSE chunks
 *     "error": { "status": 429, "message": "slow down", "code": "rate_limit_exceeded",
 *                "retryAfterSec": 2 },            answer with an HTTP error instead
 *     "dropConnection": true                      destroy the socket (network failure)
 *   }
 *
 * ── CLI script (JSON file for mock-llm-cli.ts) ────────────────────────────────────────────────────
 *   {
 *     "apiKey": "sk-test",                        optional: enforce `Authorization: Bearer sk-test`
 *     "latencyMs": 0,                             optional extra latency for every response
 *     "models": ["mock-model", "mock-vision"],    optional model ids for GET /v1/models
 *     "transcriptionText": "hello world",         optional text returned by the STT endpoint
 *     "default": { "text": "I have nothing scripted for this." },
 *     "turns": [
 *       { "text": "Opening the browser.", "toolCalls": [{ "name": "launch_app", "arguments": { "name": "firefox" } }] },
 *       { "when": { "lastToolResultContains": "launched" }, "text": "Done." },
 *       { "when": { "lastUserContains": "weather", "hasImage": true }, "text": "I see a screen.", "repeat": true }
 *     ]
 *   }
 *   For each chat request the first not-yet-used turn whose `when` matches is played (a turn without
 *   `when` always matches); `repeat: true` keeps a turn available forever. No match → `default`.
 *   `when` conditions (all must hold; strings are case-insensitive substrings):
 *     lastUserContains, lastToolResultContains, anyMessageContains, systemContains,
 *     hasImage (bool), hasTool (a tool with this name is offered), model (exact id), stream (bool),
 *     minRequest (1-based index of this chat request, inclusive), maxRequest,
 *     toolResultCount (exact number of tool messages already in the conversation).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

// ───────────────────────────── public types ─────────────────────────────

export interface MockToolCall {
  name: string;
  /** Object (serialised) or an already-serialised JSON string. */
  arguments?: unknown;
  id?: string;
}

export interface MockTurn {
  text?: string;
  reasoning?: string;
  toolCalls?: MockToolCall[];
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  usage?: { promptTokens?: number; completionTokens?: number };
  delayMs?: number;
  chunkDelayMs?: number;
  error?: { status: number; message?: string; type?: string; code?: string; retryAfterSec?: number };
  dropConnection?: boolean;
}

export interface MockImage {
  mediaType: string;
  /** Decoded size in bytes (data URLs) or 0 for remote URLs. */
  bytes: number;
  url: string;
}

export interface MockChatRequest {
  model: string;
  stream: boolean;
  messages: Array<Record<string, unknown>>;
  /** Names of the tools offered in this request. */
  toolNames: string[];
  tools: unknown[];
  images: MockImage[];
  systemText: string;
  lastUserText: string | undefined;
  /** Text content of the last `tool` message, if any. */
  lastToolResult: string | undefined;
  toolResultCount: number;
  /** 1-based index among the chat requests received by this server. */
  index: number;
  /** The full parsed JSON body. */
  body: Record<string, unknown>;
}

export interface RecordedRequest {
  method: string;
  /** Path without query, as received (e.g. "/v1/chat/completions"). */
  path: string;
  query: Record<string, string>;
  /** Lower-cased header names. */
  headers: Record<string, string>;
  bodyText: string;
  /** Parsed JSON body when the content type is JSON. */
  json?: unknown;
  /** Multipart fields (name → value or filename) for audio uploads. */
  form?: Record<string, string>;
  authorized: boolean;
  /** Present for chat completions. */
  chat?: MockChatRequest;
  at: number;
}

export interface MockRouteResult {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export type MockHandler = (req: MockChatRequest) => MockTurn | undefined | Promise<MockTurn | undefined>;
export type MockRouteHandler = (req: RecordedRequest) => MockRouteResult | Promise<MockRouteResult>;

export interface MockLlmOptions {
  port?: number;
  host?: string;
  /** When set, every endpoint requires this key (Bearer, `x-api-key` or `x-goog-api-key`). */
  apiKey?: string;
  models?: Array<string | Record<string, unknown>>;
  latencyMs?: number;
  defaultTurn?: MockTurn;
  transcriptionText?: string;
  handler?: MockHandler;
  /** Extra routes keyed "METHOD /path", e.g. { 'GET /api/tags': () => ({ json: { models: [] } }) }. */
  routes?: Record<string, MockRouteHandler>;
  /** Send the usage chunk even when the client did not ask with stream_options.include_usage. */
  alwaysSendUsage?: boolean;
}

export interface MockLlm {
  readonly port: number;
  /** "http://127.0.0.1:PORT" */
  readonly origin: string;
  /** "http://127.0.0.1:PORT/v1" */
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  readonly chatRequests: MockChatRequest[];
  queue(...turns: MockTurn[]): void;
  setHandler(h: MockHandler | undefined): void;
  setApiKey(key: string | undefined): void;
  setLatency(ms: number): void;
  setModels(models: Array<string | Record<string, unknown>>): void;
  /** Replace or add a custom route. */
  setRoute(key: string, handler: MockRouteHandler | undefined): void;
  /** The next `n` requests (any endpoint) fail with this HTTP status. */
  failNext(n: number, status: number, message?: string): void;
  reset(): void;
  stop(): Promise<void>;
}

// ───────────────────────────── script (CLI) support ─────────────────────────────

export interface ScriptCondition {
  lastUserContains?: string;
  lastToolResultContains?: string;
  anyMessageContains?: string;
  systemContains?: string;
  hasImage?: boolean;
  hasTool?: string;
  model?: string;
  stream?: boolean;
  minRequest?: number;
  maxRequest?: number;
  toolResultCount?: number;
}

export interface ScriptTurn extends MockTurn {
  when?: ScriptCondition;
  repeat?: boolean;
}

export interface MockScript {
  apiKey?: string;
  latencyMs?: number;
  models?: Array<string | Record<string, unknown>>;
  transcriptionText?: string;
  default?: MockTurn;
  turns?: ScriptTurn[];
}

function includesCI(hay: string | undefined, needle: string): boolean {
  return (hay ?? '').toLowerCase().includes(needle.toLowerCase());
}

export function matchesCondition(w: ScriptCondition | undefined, r: MockChatRequest): boolean {
  if (!w) return true;
  if (w.lastUserContains !== undefined && !includesCI(r.lastUserText, w.lastUserContains)) return false;
  if (w.lastToolResultContains !== undefined && !includesCI(r.lastToolResult, w.lastToolResultContains)) return false;
  if (w.anyMessageContains !== undefined && !includesCI(JSON.stringify(r.messages), w.anyMessageContains)) return false;
  if (w.systemContains !== undefined && !includesCI(r.systemText, w.systemContains)) return false;
  if (w.hasImage !== undefined && (r.images.length > 0) !== w.hasImage) return false;
  if (w.hasTool !== undefined && !r.toolNames.includes(w.hasTool)) return false;
  if (w.model !== undefined && r.model !== w.model) return false;
  if (w.stream !== undefined && r.stream !== w.stream) return false;
  if (w.minRequest !== undefined && r.index < w.minRequest) return false;
  if (w.maxRequest !== undefined && r.index > w.maxRequest) return false;
  if (w.toolResultCount !== undefined && r.toolResultCount !== w.toolResultCount) return false;
  return true;
}

/** Builds a handler from the script's `turns` (shared by the CLI and by tests). */
export function scriptHandler(script: MockScript): MockHandler {
  const turns = (script.turns ?? []).map((t) => ({ turn: t, used: false }));
  return (req) => {
    for (const slot of turns) {
      if (slot.used && !slot.turn.repeat) continue;
      if (!matchesCondition(slot.turn.when, req)) continue;
      slot.used = true;
      const { when: _when, repeat: _repeat, ...turn } = slot.turn;
      void _when;
      void _repeat;
      return turn;
    }
    return script.default;
  };
}

export function startMockFromScript(script: MockScript, opts: Pick<MockLlmOptions, 'port' | 'host'> = {}): Promise<MockLlm> {
  return startMockLlm({
    ...opts,
    apiKey: script.apiKey,
    latencyMs: script.latencyMs,
    models: script.models,
    transcriptionText: script.transcriptionText,
    defaultTurn: script.default,
    handler: scriptHandler(script),
  });
}

// ───────────────────────────── server ─────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const approxTokens = (s: string) => Math.max(1, Math.ceil(s.length / 4));

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : ''))
      .join('');
  }
  return '';
}

function parseImages(messages: Array<Record<string, unknown>>): MockImage[] {
  const out: MockImage[] = [];
  const visit = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as { type?: string; image_url?: { url?: string } | string };
      if (p.type !== 'image_url') continue;
      const url = typeof p.image_url === 'string' ? p.image_url : (p.image_url?.url ?? '');
      const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
      if (m) {
        const mediaType = m[1] ?? 'application/octet-stream';
        const data = m[3] ?? '';
        const bytes = m[2] ? Buffer.from(data, 'base64').length : data.length;
        out.push({ mediaType, bytes, url: url.length > 120 ? `${url.slice(0, 60)}…(${url.length} chars)` : url });
      } else {
        out.push({ mediaType: 'url', bytes: 0, url });
      }
    }
  };
  for (const m of messages) visit(m.content);
  return out;
}

function toChatRequest(body: Record<string, unknown>, index: number): MockChatRequest {
  const messages = (Array.isArray(body.messages) ? body.messages : []) as Array<Record<string, unknown>>;
  const tools = (Array.isArray(body.tools) ? body.tools : []) as unknown[];
  const toolNames = tools
    .map((t) => ((t as { function?: { name?: string } })?.function?.name ?? (t as { name?: string })?.name) as string | undefined)
    .filter((n): n is string => !!n);
  const users = messages.filter((m) => m.role === 'user');
  const toolMsgs = messages.filter((m) => m.role === 'tool');
  const lastUser = users[users.length - 1];
  const lastTool = toolMsgs[toolMsgs.length - 1];
  return {
    model: String(body.model ?? ''),
    stream: body.stream === true,
    messages,
    tools,
    toolNames,
    images: parseImages(messages),
    systemText: messages
      .filter((m) => m.role === 'system' || m.role === 'developer')
      .map((m) => textOf(m.content))
      .join('\n'),
    lastUserText: lastUser ? textOf(lastUser.content) : undefined,
    lastToolResult: lastTool ? textOf(lastTool.content) : undefined,
    toolResultCount: toolMsgs.length,
    index,
    body,
  };
}

function wavBuffer(ms = 120, sampleRate = 24000): Buffer {
  const n = Math.floor((sampleRate * ms) / 1000);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function parseMultipart(contentType: string, body: Buffer): Record<string, string> {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  const out: Record<string, string> = {};
  if (!boundary) return out;
  const text = body.toString('latin1');
  for (const part of text.split(`--${boundary}`)) {
    const hm = /content-disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(part);
    if (!hm) continue;
    const name = hm[1] as string;
    const filename = hm[2];
    const idx = part.indexOf('\r\n\r\n');
    const value = idx >= 0 ? part.slice(idx + 4).replace(/\r\n$/, '') : '';
    out[name] = filename !== undefined ? `file:${filename}:${value.length}` : value;
  }
  return out;
}

function randomId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
}

function splitText(text: string, size = 12): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export async function startMockLlm(options: MockLlmOptions = {}): Promise<MockLlm> {
  let apiKey = options.apiKey;
  let latencyMs = options.latencyMs ?? 0;
  let models = options.models ?? ['mock-model'];
  let handler = options.handler;
  let failRemaining = 0;
  let failStatus = 500;
  let failMessage = 'Injected failure';
  let chatCount = 0;
  const queued: MockTurn[] = [];
  const routes = new Map<string, MockRouteHandler>(Object.entries(options.routes ?? {}));
  const requests: RecordedRequest[] = [];
  const chatRequests: MockChatRequest[] = [];
  const defaultTurn = options.defaultTurn ?? { text: 'mock response' };
  const transcriptionText = options.transcriptionText ?? 'hello world';

  function authorized(req: IncomingMessage): boolean {
    if (!apiKey) return true;
    const h = req.headers;
    const bearer = typeof h.authorization === 'string' ? h.authorization.replace(/^Bearer\s+/i, '') : undefined;
    return bearer === apiKey || h['x-api-key'] === apiKey || h['x-goog-api-key'] === apiKey || h['api-key'] === apiKey;
  }

  function sendJson(res: ServerResponse, status: number, json: unknown, headers: Record<string, string> = {}) {
    const body = JSON.stringify(json);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers });
    res.end(body);
  }

  function sendError(res: ServerResponse, status: number, message: string, extra: { type?: string; code?: string; retryAfterSec?: number } = {}) {
    sendJson(
      res,
      status,
      { error: { message, type: extra.type ?? (status === 401 ? 'invalid_request_error' : 'api_error'), code: extra.code ?? null } },
      extra.retryAfterSec !== undefined ? { 'retry-after': String(extra.retryAfterSec) } : {},
    );
  }

  function usageOf(turn: MockTurn, chat: MockChatRequest) {
    const prompt = turn.usage?.promptTokens ?? approxTokens(JSON.stringify(chat.messages));
    const completion =
      turn.usage?.completionTokens ?? approxTokens((turn.text ?? '') + (turn.toolCalls ?? []).map((t) => JSON.stringify(t.arguments ?? {})).join(''));
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  }

  const argsString = (t: MockToolCall) => (typeof t.arguments === 'string' ? t.arguments : JSON.stringify(t.arguments ?? {}));

  function completionJson(turn: MockTurn, chat: MockChatRequest) {
    const toolCalls = (turn.toolCalls ?? []).map((t) => ({ id: t.id ?? randomId('call'), type: 'function', function: { name: t.name, arguments: argsString(t) } }));
    return {
      id: randomId('chatcmpl'),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: chat.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: turn.text ?? null,
            ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
            ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: turn.finishReason ?? (toolCalls.length ? 'tool_calls' : 'stop'),
        },
      ],
      usage: usageOf(turn, chat),
    };
  }

  async function streamTurn(res: ServerResponse, turn: MockTurn, chat: MockChatRequest) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const id = randomId('chatcmpl');
    const created = Math.floor(Date.now() / 1000);
    const gap = turn.chunkDelayMs ?? 0;
    const send = async (delta: Record<string, unknown>, finish: string | null = null) => {
      const chunk = { id, object: 'chat.completion.chunk', created, model: chat.model, choices: [{ index: 0, delta, finish_reason: finish }] };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      if (gap) await sleep(gap);
    };
    await send({ role: 'assistant', content: '' });
    if (turn.reasoning) for (const piece of splitText(turn.reasoning)) await send({ reasoning_content: piece });
    if (turn.text) for (const piece of splitText(turn.text)) await send({ content: piece });
    const calls = turn.toolCalls ?? [];
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i] as MockToolCall;
      await send({ tool_calls: [{ index: i, id: c.id ?? randomId('call'), type: 'function', function: { name: c.name, arguments: '' } }] });
      for (const piece of splitText(argsString(c), 9)) await send({ tool_calls: [{ index: i, function: { arguments: piece } }] });
    }
    await send({}, turn.finishReason ?? (calls.length ? 'tool_calls' : 'stop'));
    const includeUsage = (chat.body.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true || options.alwaysSendUsage;
    if (includeUsage) {
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: chat.model, choices: [], usage: usageOf(turn, chat) })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  }

  async function handleChat(req: IncomingMessage, res: ServerResponse, rec: RecordedRequest) {
    const body = (rec.json && typeof rec.json === 'object' ? rec.json : {}) as Record<string, unknown>;
    const chat = toChatRequest(body, ++chatCount);
    rec.chat = chat;
    chatRequests.push(chat);

    let turn = queued.shift();
    if (!turn && handler) turn = await handler(chat);
    turn ??= defaultTurn;

    const delay = (turn.delayMs ?? 0) + latencyMs;
    if (delay > 0) await sleep(delay);
    if (turn.dropConnection) {
      req.socket.destroy();
      return;
    }
    if (turn.error) {
      return sendError(res, turn.error.status, turn.error.message ?? 'Injected error', turn.error);
    }
    if (chat.stream) return streamTurn(res, turn, chat);
    return sendJson(res, 200, completionJson(turn, chat));
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : (v ?? '');
    const ct = headers['content-type'] ?? '';
    const rec: RecordedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      headers,
      bodyText: ct.includes('multipart') ? `<multipart ${raw.length} bytes>` : raw.toString('utf8'),
      authorized: authorized(req),
      at: Date.now(),
    };
    if (ct.includes('json') && raw.length) {
      try {
        rec.json = JSON.parse(raw.toString('utf8'));
      } catch {
        // leave undefined: handled below as a 400
      }
    }
    if (ct.includes('multipart')) rec.form = parseMultipart(ct, raw);
    requests.push(rec);

    if (!rec.authorized) return sendError(res, 401, 'Incorrect API key provided.', { type: 'invalid_request_error', code: 'invalid_api_key' });
    if (latencyMs > 0 && !(rec.method === 'POST' && /chat\/completions$/.test(rec.path))) await sleep(latencyMs);

    if (failRemaining > 0) {
      failRemaining--;
      return sendError(res, failStatus, failMessage);
    }

    const custom = routes.get(`${rec.method} ${rec.path}`);
    if (custom) {
      const r = await custom(rec);
      if (r.json !== undefined) return sendJson(res, r.status ?? 200, r.json, r.headers);
      res.writeHead(r.status ?? 200, { 'content-type': 'text/plain', ...(r.headers ?? {}) });
      return void res.end(r.text ?? '');
    }

    const p = rec.path.replace(/^\/v1(?=\/)/, '');
    if (rec.method === 'POST' && p === '/chat/completions') {
      if (rec.json === undefined) return sendError(res, 400, 'Invalid JSON body');
      return handleChat(req, res, rec);
    }
    if (rec.method === 'GET' && p === '/models') {
      const data = models.map((m) => (typeof m === 'string' ? { id: m, object: 'model', created: 1_700_000_000, owned_by: 'mock' } : m));
      return sendJson(res, 200, { object: 'list', data });
    }
    if (rec.method === 'POST' && p === '/audio/transcriptions') {
      if (rec.form?.response_format === 'text') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return void res.end(transcriptionText);
      }
      return sendJson(res, 200, { text: transcriptionText });
    }
    if (rec.method === 'POST' && p === '/audio/speech') {
      const wav = wavBuffer();
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length });
      return void res.end(wav);
    }
    return sendError(res, 404, `Unknown route ${rec.method} ${rec.path}`, { type: 'not_found_error', code: 'not_found' });
  }

  const server: Server = createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (!res.headersSent) sendError(res, 500, e instanceof Error ? e.message : String(e));
      else res.end();
    });
  });
  const sockets = new Set<Socket>();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const host = options.host ?? '127.0.0.1';
  const origin = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;

  return {
    port,
    origin,
    baseUrl: `${origin}/v1`,
    requests,
    chatRequests,
    queue: (...t) => void queued.push(...t),
    setHandler: (h) => void (handler = h),
    setApiKey: (k) => void (apiKey = k),
    setLatency: (ms) => void (latencyMs = ms),
    setModels: (m) => void (models = m),
    setRoute: (key, h) => void (h ? routes.set(key, h) : routes.delete(key)),
    failNext: (n, status, message) => {
      failRemaining = n;
      failStatus = status;
      failMessage = message ?? 'Injected failure';
    },
    reset: () => {
      requests.length = 0;
      chatRequests.length = 0;
      queued.length = 0;
      chatCount = 0;
      failRemaining = 0;
    },
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
