/**
 * Real OpenAI audio helpers for the real-voice e2e scenario (needs OPENAI_API_KEY in the env;
 * never prints it).
 *
 *   tsx e2e/lib/openai-audio.ts tts "<text>" <out.wav> [model] [voice]   synthesize a WAV fixture
 *   tsx e2e/lib/openai-audio.ts stt <file.wav|file.pcm> [model]           print the transcript
 *
 * `.pcm` input = raw 16-bit mono 24 kHz (what /audio/speech returns with response_format=pcm);
 * it is wrapped in a WAV header before upload.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const key = process.env.OPENAI_API_KEY;
if (!key) {
  console.error('openai-audio: OPENAI_API_KEY is not set');
  process.exit(2);
}
const BASE = 'https://api.openai.com/v1';
const [cmd, a1, a2, a3, a4] = process.argv.slice(2);

function wavHeader(dataLen: number, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataLen, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(dataLen, 40);
  return h;
}

async function tts(text: string, outPath: string, model = 'tts-1', voice = 'alloy') {
  const res = await fetch(`${BASE}/audio/speech`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    // Raw PCM (24 kHz s16le) + our own header: OpenAI's streamed WAV has a placeholder data
    // length that strict readers (hound) reject.
    body: JSON.stringify({ model, voice, input: text, response_format: 'pcm' }),
  });
  const pcm = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${pcm.toString('utf8').slice(0, 300)}`);
  const even = pcm.subarray(0, pcm.length - (pcm.length % 2));
  const data = Buffer.concat([wavHeader(even.length, 24000), even]);
  writeFileSync(outPath, data);
  console.log(`wrote ${outPath} (${data.length} bytes, ${model}/${voice})`);
}

async function stt(file: string, model = 'whisper-1', language?: string) {
  let data: Buffer = readFileSync(file);
  let name = basename(file);
  if (file.endsWith('.pcm')) {
    data = Buffer.concat([wavHeader(data.length, 24000), data]);
    name = name.replace(/\.pcm$/, '.wav');
  }
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)], { type: 'audio/wav' }), name);
  form.append('model', model);
  form.append('response_format', 'json');
  if (language) form.append('language', language);
  const res = await fetch(`${BASE}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
  const body = await res.text();
  if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${body.slice(0, 300)}`);
  console.log((JSON.parse(body) as { text?: string }).text ?? '');
}

(async () => {
  if (cmd === 'tts' && a1 && a2) await tts(a1, a2, a3, a4);
  else if (cmd === 'stt' && a1) await stt(a1, a2, a3);
  else {
    console.error('usage: openai-audio.ts tts "<text>" <out.wav> [model] [voice] | stt <file> [model]');
    process.exit(2);
  }
})().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
