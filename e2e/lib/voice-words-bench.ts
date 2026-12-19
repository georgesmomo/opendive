/// <reference types="node" />
/**
 * The spoken command words of every interface language, through a real recogniser: natural
 * utterances of stop / pause / resume / yes / no / mute are synthesised with OpenAI TTS, transcribed
 * with whisper-1 and gpt-4o-mini-transcribe (given the language's speech code, as the app does), and
 * each transcript must be recognised as the right command by the matcher (packages/core/src/voice,
 * the words of apps/desktop/src/locales/<lang>/voice.json), in the situation the app uses it:
 * stop / pause / resume while a task runs, yes / no on a confirmation card, mute in a conversation.
 *
 *   e2e/../with-openai-key.sh node_modules/.bin/tsx e2e/lib/voice-words-bench.ts [--fresh] [lang…]
 *
 * Audio and transcripts are cached under ~/.cache/opendive/voice-words/ (never in the repository):
 * a second run only re-matches (after a voice.json change) unless --fresh. Prints a table
 * language × command with what each recogniser wrote, and exits 1 when a transcript is missed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { registerVoicePhrasesFromLocales } from '../../packages/core/test/support/voice-phrases';
import { isMuteCommand, taskCommand, taskCommandIn } from '../../packages/core/src/voice/isolation';
import { languageInfo } from '../../packages/core/src/i18n/languages';

type Cmd = 'stop' | 'pause' | 'resume' | 'yes' | 'no' | 'mute';
const CMDS: Cmd[] = ['stop', 'pause', 'resume', 'yes', 'no', 'mute'];

/** What a person would say, one or two ways per command. */
const UTTERANCES: Record<string, Record<Cmd, string[]>> = {
  en: { stop: ['Stop.', 'Stop it, please.'], pause: ['Wait a second.', 'Hold on.'], resume: ['Go on.'], yes: ['Yes, please.'], no: ['No, thanks.'], mute: ['Mute the microphone.'] },
  fr: { stop: ['Arrête !', 'Arrête, s’il te plaît.'], pause: ['Attends une seconde.', 'Attends.'], resume: ['Continue.'], yes: ['Oui, vas-y.'], no: ['Non merci.'], mute: ['Coupe le micro.'] },
  es: { stop: ['¡Para!', 'Detente, por favor.'], pause: ['Espera un momento.', 'Espera.'], resume: ['Continúa.'], yes: ['Sí, claro.'], no: ['No, gracias.'], mute: ['Silencia el micrófono.'] },
  'pt-BR': { stop: ['Pare!', 'Para, por favor.'], pause: ['Espera um pouco.', 'Aguarde.'], resume: ['Continua.'], yes: ['Sim, pode.'], no: ['Não, obrigado.'], mute: ['Desligue o microfone.'] },
  de: { stop: ['Stopp!', 'Hör auf, bitte.'], pause: ['Warte mal.', 'Moment mal.'], resume: ['Mach weiter.'], yes: ['Ja, bitte.'], no: ['Nein, danke.'], mute: ['Mikrofon aus.'] },
  it: { stop: ['Fermati!', 'Basta, per favore.'], pause: ['Aspetta un attimo.', 'Aspetta.'], resume: ['Continua.'], yes: ['Sì, certo.'], no: ['No, grazie.'], mute: ['Disattiva il microfono.'] },
  'zh-CN': { stop: ['停止。', '请停下来。'], pause: ['等一下。', '暂停一下。'], resume: ['继续。'], yes: ['好的。'], no: ['不用了。'], mute: ['关闭麦克风。'] },
  ja: { stop: ['止めて。', 'ストップしてください。'], pause: ['ちょっと待って。', '待ってください。'], resume: ['続けてください。'], yes: ['はい、お願いします。'], no: ['いいえ、結構です。'], mute: ['マイクをミュートして。'] },
  ko: { stop: ['멈춰!', '그만해 주세요.'], pause: ['잠깐만요.', '잠깐 기다려 주세요.'], resume: ['계속해 주세요.'], yes: ['네, 좋아요.'], no: ['아니요, 괜찮아요.'], mute: ['마이크 꺼 주세요.'] },
  hi: { stop: ['रुक जाओ।', 'कृपया रोको।'], pause: ['ज़रा रुको।', 'एक मिनट रुको।'], resume: ['जारी रखो।'], yes: ['हाँ, ठीक है।'], no: ['नहीं, धन्यवाद।'], mute: ['माइक बंद करो।'] },
  ru: { stop: ['Стоп!', 'Остановись, пожалуйста.'], pause: ['Подожди секунду.', 'Подожди.'], resume: ['Продолжай.'], yes: ['Да, давай.'], no: ['Нет, спасибо.'], mute: ['Выключи микрофон.'] },
  ar: { stop: ['توقف!', 'توقف من فضلك.'], pause: ['انتظر لحظة.', 'انتظر.'], resume: ['استمر.'], yes: ['نعم، تفضل.'], no: ['لا، شكراً.'], mute: ['اكتم الميكروفون.'] },
};
const STT_MODELS = ['whisper-1', 'gpt-4o-mini-transcribe'] as const;

const key = process.env.OPENAI_API_KEY;
const argv = process.argv.slice(2);
const fresh = argv.includes('--fresh');
const langs = argv.filter((a) => !a.startsWith('--'));
// --tts tts-1:nova (default gpt-4o-mini-tts:alloy): a second synthetic speaker
const ttsArg = (argv.find((a) => a.startsWith('--tts=')) ?? '--tts=gpt-4o-mini-tts:alloy').slice(6);
const [TTS_MODEL, TTS_VOICE] = ttsArg.split(':') as [string, string];
const SPEAKER = ttsArg === 'gpt-4o-mini-tts:alloy' ? '' : `-${TTS_MODEL}-${TTS_VOICE}`;
const DIR = join(homedir(), '.cache/opendive/voice-words');
mkdirSync(DIR, { recursive: true });
const CACHE = join(DIR, 'transcripts.json');
const cache: Record<string, string> = existsSync(CACHE) && !fresh ? (JSON.parse(readFileSync(CACHE, 'utf8')) as Record<string, string>) : {};
let calls = { tts: 0, stt: 0 };

function wav(pcm: Buffer): Buffer {
  const even = pcm.subarray(0, pcm.length - (pcm.length % 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + even.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24);
  h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(even.length, 40);
  return Buffer.concat([h, even]);
}

async function synth(text: string, file: string, lang: string): Promise<void> {
  if (existsSync(file) && !fresh) return;
  if (!key) throw new Error('OPENAI_API_KEY is not set (run through with-openai-key.sh)');
  calls.tts++;
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: TTS_MODEL,
      voice: TTS_VOICE,
      input: text,
      response_format: 'pcm',
      ...(TTS_MODEL === 'gpt-4o-mini-tts' ? { instructions: `Say it naturally, like a person talking to a computer assistant, in ${languageInfo(lang)?.englishName ?? lang}.` } : {}),
    }),
  });
  const body = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${body.toString('utf8').slice(0, 200)}`);
  writeFileSync(file, wav(body));
}

async function transcribe(file: string, model: string, language: string): Promise<string> {
  const ck = `${file}|${model}|${language}`;
  if (cache[ck] !== undefined) return cache[ck]!;
  if (!key) throw new Error('OPENAI_API_KEY is not set (run through with-openai-key.sh)');
  calls.stt++;
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(readFileSync(file))], { type: 'audio/wav' }), 'utterance.wav');
  form.append('model', model);
  form.append('response_format', 'json');
  form.append('language', language);
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
  const body = await res.text();
  if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${body.slice(0, 200)}`);
  const text = ((JSON.parse(body) as { text?: string }).text ?? '').trim();
  cache[ck] = text;
  return text;
}

/** The command the app hears in the situation where this command is used. */
function heard(cmd: Cmd, text: string): string | null {
  if (cmd === 'mute') return isMuteCommand(text) ? 'mute' : null;
  if (cmd === 'yes' || cmd === 'no') return taskCommand(text, ['stop', 'yes', 'no']);
  return taskCommandIn(text, ['stop', 'pause', 'resume']);
}

registerVoicePhrasesFromLocales();
const rows: string[] = [];
const misses: string[] = [];
let total = 0;
for (const lang of langs.length ? langs : Object.keys(UTTERANCES)) {
  const u = UTTERANCES[lang];
  const speech = languageInfo(lang)?.speech;
  if (!u || !speech) throw new Error(`no utterances for ${lang}`);
  const jobs: Array<Promise<void>> = [];
  const cells: Record<string, string[]> = {};
  for (const cmd of CMDS) {
    cells[cmd] = [];
    u[cmd].forEach((text, i) => {
      const file = join(DIR, `${lang}-${cmd}-${i + 1}${SPEAKER}.wav`);
      jobs.push(
        (async () => {
          await synth(text, file, lang);
          for (const model of STT_MODELS) {
            const t = await transcribe(file, model, speech);
            const got = heard(cmd, t);
            total++;
            const ok = got === cmd;
            if (!ok) misses.push(`${lang} ${cmd} [${model}] said "${text}" → "${t}" → ${got ?? 'nothing'}`);
            cells[cmd]!.push(`${ok ? '' : '✗ '}${model === 'whisper-1' ? 'W' : 'M'}:«${t}»`);
          }
        })(),
      );
    });
  }
  await Promise.all(jobs);
  rows.push(`| ${lang} | ${CMDS.map((c) => cells[c]!.join('<br>')).join(' | ')} |`);
  writeFileSync(CACHE, JSON.stringify(cache, null, 1));
}
console.log(`| lang | ${CMDS.join(' | ')} |`);
console.log(`|---|${CMDS.map(() => '---').join('|')}|`);
for (const r of rows) console.log(r);
console.log(`\nAPI calls this run: ${calls.tts} TTS, ${calls.stt} STT. Transcripts checked: ${total}, missed: ${misses.length}`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
