/// <reference types="node" />
/* eslint-disable @typescript-eslint/no-explicit-any -- poking at loosely typed JSON payloads */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startMockFromScript, startMockLlm, type MockLlm, type MockScript } from '../support/mock-llm-server';

let mock: MockLlm | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('mock LLM server (raw HTTP)', () => {
  it('non-stream chat completion shape', async () => {
    mock = await startMockLlm();
    mock.queue({ text: 'hi', usage: { promptTokens: 3, completionTokens: 2 } });
    const j = (await (await post(`${mock.baseUrl}/chat/completions`, { model: 'm', messages: [{ role: 'user', content: 'yo' }] })).json()) as Record<string, any>;
    expect(j.object).toBe('chat.completion');
    expect(j.choices[0].message).toMatchObject({ role: 'assistant', content: 'hi' });
    expect(j.choices[0].finish_reason).toBe('stop');
    expect(j.usage).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
  });

  it('SSE stream: role chunk, content deltas, tool_call deltas, finish, usage chunk, [DONE]', async () => {
    mock = await startMockLlm();
    mock.queue({ text: 'abc', toolCalls: [{ name: 'f', arguments: { a: 1 }, id: 'call_x' }] });
    const res = await post(`${mock.baseUrl}/chat/completions`, { model: 'm', stream: true, stream_options: { include_usage: true }, messages: [] });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const raw = await res.text();
    const events = raw.split('\n\n').filter(Boolean).map((e) => e.replace(/^data: /, ''));
    expect(events.at(-1)).toBe('[DONE]');
    const chunks = events.slice(0, -1).map((e) => JSON.parse(e) as any);
    expect(chunks[0].choices[0].delta).toMatchObject({ role: 'assistant' });
    const text = chunks.map((c) => c.choices[0]?.delta?.content ?? '').join('');
    expect(text).toBe('abc');
    const toolChunks = chunks.flatMap((c) => c.choices[0]?.delta?.tool_calls ?? []);
    expect(toolChunks[0]).toMatchObject({ index: 0, id: 'call_x', type: 'function', function: { name: 'f' } });
    expect(toolChunks.map((t: any) => t.function.arguments).join('')).toBe('{"a":1}');
    const finish = chunks.find((c) => c.choices[0]?.finish_reason);
    expect(finish.choices[0].finish_reason).toBe('tool_calls');
    const usage = chunks.at(-1);
    expect(usage.choices).toEqual([]);
    expect(usage.usage.total_tokens).toBeGreaterThan(0);
  });

  it('no usage chunk unless requested', async () => {
    mock = await startMockLlm();
    const raw = await (await post(`${mock.baseUrl}/chat/completions`, { model: 'm', stream: true, messages: [] })).text();
    expect(raw).not.toContain('"usage"');
  });

  it('queue first, then handler, then default; handler sees the conversation', async () => {
    mock = await startMockLlm({ defaultTurn: { text: 'default' } });
    mock.setHandler((r) => (r.lastToolResult === 'X' ? { toolCalls: [{ name: 'next', arguments: {} }] } : r.lastUserText === 'only-handler' ? { text: 'handled' } : undefined));
    mock.queue({ text: 'queued' });
    const ask = async (messages: unknown[]) => ((await (await post(`${mock!.baseUrl}/chat/completions`, { model: 'm', messages })).json()) as any).choices[0].message;
    expect((await ask([{ role: 'user', content: 'only-handler' }])).content).toBe('queued');
    expect((await ask([{ role: 'user', content: 'only-handler' }])).content).toBe('handled');
    expect((await ask([{ role: 'user', content: 'a' }, { role: 'tool', tool_call_id: 'c', content: 'X' }])).tool_calls[0].function.name).toBe('next');
    expect((await ask([{ role: 'user', content: 'zzz' }])).content).toBe('default');
  });

  it('records requests: tools, images, headers, auth', async () => {
    mock = await startMockLlm({ apiKey: 'sk-test' });
    const body = {
      model: 'm',
      tools: [{ type: 'function', function: { name: 'click', parameters: {} } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQ' } }] }],
    };
    expect((await post(`${mock.baseUrl}/chat/completions`, body)).status).toBe(401);
    expect(mock.requests[0]?.authorized).toBe(false);
    expect((await post(`${mock.baseUrl}/chat/completions`, body, { authorization: 'Bearer sk-test' })).status).toBe(200);
    const c = mock.chatRequests[0]!;
    expect(c.toolNames).toEqual(['click']);
    expect(c.images).toHaveLength(1);
    expect(c.images[0]).toMatchObject({ mediaType: 'image/jpeg', bytes: 6 });
    expect(c.lastUserText).toBe('look');
    expect(mock.requests[1]?.authorized).toBe(true);
  });

  it('error / latency injection and failNext', async () => {
    mock = await startMockLlm();
    mock.queue({ error: { status: 429, message: 'slow down', retryAfterSec: 2 } });
    const r = await post(`${mock.baseUrl}/chat/completions`, { model: 'm', messages: [] });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('2');
    expect(((await r.json()) as any).error.message).toBe('slow down');
    mock.failNext(2, 500);
    expect((await fetch(`${mock.baseUrl}/models`)).status).toBe(500);
    expect((await post(`${mock.baseUrl}/chat/completions`, { model: 'm', messages: [] })).status).toBe(500);
    expect((await fetch(`${mock.baseUrl}/models`)).status).toBe(200);
    mock.queue({ delayMs: 80, text: 'late' });
    const t0 = Date.now();
    await post(`${mock.baseUrl}/chat/completions`, { model: 'm', messages: [] });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(70);
  });

  it('models endpoint, also without the /v1 prefix', async () => {
    mock = await startMockLlm({ models: ['x', 'y'] });
    expect(((await (await fetch(`${mock.origin}/models`)).json()) as any).data.map((m: any) => m.id)).toEqual(['x', 'y']);
    expect(((await (await fetch(`${mock.baseUrl}/models`)).json()) as any).data).toHaveLength(2);
  });

  it('audio transcription (multipart) returns the fixed text', async () => {
    mock = await startMockLlm({ transcriptionText: 'open the browser' });
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(32)], { type: 'audio/wav' }), 'speech.wav');
    form.set('model', 'whisper-1');
    form.set('language', 'en');
    const j = (await (await fetch(`${mock.baseUrl}/audio/transcriptions`, { method: 'POST', body: form })).json()) as { text: string };
    expect(j.text).toBe('open the browser');
    expect(mock.requests[0]?.form).toMatchObject({ model: 'whisper-1', language: 'en' });
    expect(mock.requests[0]?.form?.file).toMatch(/^file:speech\.wav:/);
  });

  it('audio speech returns a valid WAV', async () => {
    mock = await startMockLlm();
    const res = await post(`${mock.baseUrl}/audio/speech`, { model: 'tts-1', input: 'hello', voice: 'alloy' });
    expect(res.headers.get('content-type')).toBe('audio/wav');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
    expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
    expect(buf.readUInt16LE(22)).toBe(1); // mono
    expect(buf.readUInt16LE(34)).toBe(16); // bits
    expect(buf.readUInt32LE(40)).toBe(buf.length - 44);
    expect(buf.length).toBeGreaterThan(1000);
    expect(mock.requests[0]?.json).toMatchObject({ input: 'hello', voice: 'alloy' });
  });

  it('unknown routes → 404 JSON', async () => {
    mock = await startMockLlm();
    const r = await fetch(`${mock.baseUrl}/nope`);
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).error.message).toMatch(/Unknown route/);
  });
});

describe('script format', () => {
  const script: MockScript = {
    apiKey: 'k',
    models: ['scripted-model'],
    default: { text: 'nothing scripted' },
    turns: [
      { text: 'Opening.', toolCalls: [{ name: 'launch_app', arguments: { name: 'firefox' } }] },
      { when: { lastToolResultContains: 'LAUNCHED' }, text: 'Done.' },
      { when: { hasImage: true, lastUserContains: 'screen' }, text: 'I see it.', repeat: true },
      { when: { hasTool: 'special' }, text: 'special tool offered' },
      { when: { minRequest: 6, maxRequest: 6 }, text: 'sixth' },
    ],
  };
  const chat = (m: MockLlm, messages: unknown[], extra: Record<string, unknown> = {}) =>
    post(`${m.baseUrl}/chat/completions`, { model: 'm', messages, ...extra }, { authorization: 'Bearer k' }).then((r) => r.json() as Promise<any>);

  it('plays turns in order, honours conditions, repeat, and falls back to default', async () => {
    mock = await startMockFromScript(script);
    expect((await chat(mock, [{ role: 'user', content: 'start' }])).choices[0].message.tool_calls[0].function.name).toBe('launch_app');
    // unconditional turn consumed; conditional ones wait for their condition
    expect((await chat(mock, [{ role: 'user', content: 'start' }])).choices[0].message.content).toBe('nothing scripted');
    expect((await chat(mock, [{ role: 'user', content: 'x' }, { role: 'tool', tool_call_id: 'c', content: 'app launched' }])).choices[0].message.content).toBe('Done.');
    const img = [{ role: 'user', content: [{ type: 'text', text: 'what is on my screen' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }];
    expect((await chat(mock, img)).choices[0].message.content).toBe('I see it.');
    expect((await chat(mock, img)).choices[0].message.content).toBe('I see it.'); // repeat
    expect((await chat(mock, [{ role: 'user', content: 'q' }])).choices[0].message.content).toBe('sixth');
    expect((await chat(mock, [{ role: 'user', content: 'q' }], { tools: [{ type: 'function', function: { name: 'special' } }] })).choices[0].message.content).toBe('special tool offered');
    const models = (await (await fetch(`${mock.baseUrl}/models`, { headers: { authorization: 'Bearer k' } })).json()) as any;
    expect(models.data[0].id).toBe('scripted-model');
    expect((await fetch(`${mock.baseUrl}/models`)).status).toBe(401);
  });

  it('the CLI serves a script file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mock-llm-'));
    const file = join(dir, 'script.json');
    writeFileSync(file, JSON.stringify({ turns: [{ text: 'from the cli' }] }));
    const child = spawn(process.execPath, ['--import', 'tsx', 'test/support/mock-llm-cli.ts', '--port', '0', '--script', file, '--quiet'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let out = '';
        const t = setTimeout(() => reject(new Error(`CLI did not start: ${out}`)), 15_000);
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          const m = /listening on (\S+)/.exec(out);
          if (m) {
            clearTimeout(t);
            resolve(m[1] as string);
          }
        });
        child.stderr.on('data', (d: Buffer) => (out += d.toString()));
        child.on('exit', (c) => reject(new Error(`CLI exited ${c}: ${out}`)));
      });
      const j = (await (await post(`${url}/chat/completions`, { model: 'm', messages: [] })).json()) as any;
      expect(j.choices[0].message.content).toBe('from the cli');
    } finally {
      child.kill('SIGTERM');
    }
  }, 30_000);
});
