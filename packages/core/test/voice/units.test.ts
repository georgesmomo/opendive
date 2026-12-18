import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  concatChunks,
  chunkDurationMs,
  isStopCommand,
  matchWakePhrase,
  parseWav,
  PcmStreamDecoder,
  pcmChunkFromInt16,
  SentenceChunker,
  shouldSpeakResponse,
  speakableText,
  splitSentences,
  wavFromPcm,
} from '../../src/voice/index';

describe('sentence chunker', () => {
  const cases: Array<[string, string[]]> = [
    ['Hello there. How are you? Fine!', ['Hello there.', 'How are you?', 'Fine!']],
    ['Dr. Smith paid 3.50 euros, i.e. not much. Next one.', ['Dr. Smith paid 3.50 euros, i.e. not much.', 'Next one.']],
    ['M. Dupont arrive. Il est 10 h.', ['M. Dupont arrive.', 'Il est 10 h.']],
    ['J. K. Rowling wrote it. Yes.', ['J. K. Rowling wrote it.', 'Yes.']],
    ['Steps:\n1. Open the app.\n2. Click **Save**.\n- Done', ['Steps:', 'Open the app.', 'Click Save.', 'Done']],
    ['Wait... what happened? Version 2.1 is out.', ['Wait... what happened?', 'Version 2.1 is out.']],
    ['See [the docs](https://example.com/a/b?c=1) or https://www.opendive.dev/install/linux now.', ['See the docs or opendive.dev now.']],
    ['Run this:\n```bash\nrm -rf /tmp/x. Then this.\n```\nAll done.', ['Run this:', 'All done.']],
    ['Use `npm i` then `const x = { a: 1 };` ok.', ['Use npm i then ok.']],
    ['## Title\n> quoted text.', ['Title', 'quoted text.']],
    ['你好。今天天气很好！', ['你好。', '今天天气很好！']],
    ['"Really?" she asked. Then left.', ['"Really?" she asked.', 'Then left.']],
  ];
  it.each(cases)('%j', (input, expected) => {
    expect(splitSentences(input)).toEqual(expected);
  });

  it('streams deltas and only emits complete sentences', () => {
    const c = new SentenceChunker();
    const out: string[] = [];
    for (const d of ['Hel', 'lo wor', 'ld. Th', 'e price is 3', '.5 dollars', '. Code: ``', '`js\nx. y.\n`', '``\nEnd']) out.push(...c.push(d));
    expect(out).toEqual(['Hello world.', 'The price is 3.5 dollars.', 'Code:']);
    expect(c.flush()).toEqual(['End']);
  });

  it('waits for the next char before deciding on a period', () => {
    const c = new SentenceChunker();
    expect(c.push('I met Mr.')).toEqual([]);
    expect(c.push(' Bean. ')).toEqual([]);
    expect(c.push('He')).toEqual(['I met Mr. Bean.']);
  });

  it('cuts very long runs', () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const s = splitSentences(long, { maxChars: 120 });
    expect(s.length).toBeGreaterThan(2);
    expect(s.every((x) => x.length <= 125)).toBe(true);
  });

  it('speakable text strips markdown', () => {
    expect(speakableText('**Bold** and _it_ and ~~x~~ | a | b |')).toBe('Bold and it and x, a, b,');
  });
});

describe('wake phrase', () => {
  const hits: Array<[string, string, string]> = [
    ['hey dive', 'Hey Dive, open Firefox', 'open Firefox'],
    ['hey dive', 'hey, Dive!', ''],
    ['hey dive', 'Hé dive ouvre le terminal', 'ouvre le terminal'],
    ['hey dive', 'Heydive what is the weather', 'what is the weather'],
    ['hey dive', 'OK, hey dive. Search cats.', 'Search cats.'],
    ['hey dive', 'Hey di ve, stop', 'stop'],
    ['hey dive', 'Hey, dives open mail', 'open mail'],
    ['salut dive', 'Salut Dive ! Ouvre mes mails.', 'Ouvre mes mails.'],
    ['ok ordinateur', 'Ok, ordinateur : ouvre le terminal', 'ouvre le terminal'],
    ['ok ordinateur', 'okay ordinateur ferme tout', 'ferme tout'],
    ['Jarvis', 'jarvis, lights', 'lights'],
    ['Écoute Dive', 'ecoute dive lance spotify', 'lance spotify'],
  ];
  it.each(hits)('%s ⊂ %j', (phrase, text, rest) => {
    const m = matchWakePhrase(text, phrase);
    expect(m).not.toBeNull();
    expect(m!.rest).toBe(rest);
  });

  const misses: Array<[string, string]> = [
    ['hey dive', 'they dive into the pool'],
    ['hey dive', 'hey five'],
    ['hey dive', 'hey david how are you'],
    ['hey dive', 'a dive'],
    ['hey dive', 'open firefox'],
    ['hey dive', 'hey'],
    ['salut dive', 'salut david'],
    ['ok ordinateur', 'ordinateur portable'],
    ['Jarvis', 'Travis'],
  ];
  it.each(misses)('%s ⊄ %j', (phrase, text) => {
    expect(matchWakePhrase(text, phrase)).toBeNull();
  });
});

describe('policies', () => {
  const v = { enabled: true, speakResponses: true };
  it('speaks voice answers only, unless alwaysSpeak', () => {
    expect(shouldSpeakResponse(v, 'voice')).toBe(true);
    expect(shouldSpeakResponse(v, 'text')).toBe(false);
    expect(shouldSpeakResponse({ ...v, alwaysSpeak: true }, 'text')).toBe(true);
    expect(shouldSpeakResponse({ ...v, speakResponses: false }, 'voice')).toBe(false);
    expect(shouldSpeakResponse({ ...v, enabled: false, alwaysSpeak: true }, 'voice')).toBe(false);
  });
  it('stop commands', () => {
    for (const t of ['Stop!', 'stop it', 'Arrête.', 'tais-toi', 'Annule', 'never mind', 'OK stop', "ça suffit"]) expect(isStopCommand(t), t).toBe(true);
    for (const t of ['stop the music in spotify', 'arrête le minuteur dans dix minutes', 'open settings']) expect(isStopCommand(t), t).toBe(false);
  });
});

describe('pcm', () => {
  it('base64 round trip for all lengths', () => {
    for (let n = 0; n < 20; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
      expect(base64ToBytes(bytesToBase64(b))).toEqual(b);
      expect(bytesToBase64(b)).toBe(Buffer.from(b).toString('base64'));
    }
  });
  it('wav encode/parse and duration', () => {
    const c = pcmChunkFromInt16(Int16Array.from([1, -2, 3, 32767]), 8000);
    const w = parseWav(wavFromPcm(base64ToBytes(c.dataBase64), 8000));
    expect(w.sampleRate).toBe(8000);
    expect(bytesToBase64(w.data)).toBe(c.dataBase64);
    expect(chunkDurationMs(pcmChunkFromInt16(new Int16Array(1600), 16000))).toBe(100);
    expect(chunkDurationMs(concatChunks([c, c])!)).toBe(1);
  });
  it('stream decoder: WAV split anywhere, raw PCM with odd boundaries', () => {
    const pcm = Uint8Array.from({ length: 400 }, (_, i) => i & 255);
    const wav = wavFromPcm(pcm, 22050);
    const d = new PcmStreamDecoder(24000);
    const out = [3, 10, 41, 100, 400].reduce<Uint8Array[]>((acc, end, i, arr) => {
      const start = i ? arr[i - 1]! : 0;
      for (const c of d.push(wav.subarray(start, end))) {
        expect(c.sampleRate).toBe(22050);
        acc.push(base64ToBytes(c.dataBase64));
      }
      return acc;
    }, []);
    for (const c of d.push(wav.subarray(400))) out.push(base64ToBytes(c.dataBase64));
    expect(Buffer.concat(out)).toEqual(Buffer.from(pcm));
    const r = new PcmStreamDecoder(24000);
    const parts = [...r.push(pcm.subarray(0, 13)), ...r.push(pcm.subarray(13, 101)), ...r.push(pcm.subarray(101)), ...r.end()];
    expect(parts.every((p) => p.sampleRate === 24000 && base64ToBytes(p.dataBase64).length % 2 === 0)).toBe(true);
    expect(Buffer.concat(parts.map((p) => base64ToBytes(p.dataBase64)))).toEqual(Buffer.from(pcm));
  });
});
