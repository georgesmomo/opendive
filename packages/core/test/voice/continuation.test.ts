import { describe, expect, it } from 'vitest';
import { endsWithContinuation, joinUtterances, looksUnfinished } from '../../src/voice/continuation';
import { continuationPhrases } from '../../src/voice/phrases';

// test/setup.ts registers the voice.json of every shipped language.
describe('looksUnfinished: the speaker is not done', () => {
  it('French', () => {
    expect(looksUnfinished('Est-ce que tu peux lancer Firefox et...')).toBe(true);
    expect(looksUnfinished('Est-ce que tu peux lancer Firefox et…')).toBe(true);
    expect(looksUnfinished('Est-ce que tu peux lancer Firefox et')).toBe(true);
    expect(looksUnfinished('Ouvre le navigateur et puis')).toBe(true);
    expect(looksUnfinished('Ouvre le navigateur, euh')).toBe(true);
    expect(looksUnfinished('Cherche la météo parce que')).toBe(true);
    expect(looksUnfinished('Ouvre Firefox,')).toBe(true);
    expect(looksUnfinished('Est-ce que tu peux lancer Firefox ?')).toBe(false);
    expect(looksUnfinished('Ouvre Firefox.')).toBe(false);
    expect(looksUnfinished('Ouvre Firefox')).toBe(false);
    // "et" inside a word or a sentence is not the end of the utterance
    expect(looksUnfinished('Ouvre le site du cadet')).toBe(false);
    expect(looksUnfinished('Mets le son et la lumière')).toBe(false);
  });

  it('English', () => {
    expect(looksUnfinished('Can you open Firefox and')).toBe(true);
    expect(looksUnfinished('Open Firefox and then')).toBe(true);
    expect(looksUnfinished('Open Firefox, um')).toBe(true);
    expect(looksUnfinished('Open Firefox because')).toBe(true);
    expect(looksUnfinished('Open Firefox...')).toBe(true);
    expect(looksUnfinished('Open Firefox and search for flights.')).toBe(false);
    expect(looksUnfinished('Can you open Firefox?')).toBe(false);
    expect(looksUnfinished('Open the brand page')).toBe(false); // "brand" ends with "and": not the word
  });

  it('German', () => {
    expect(looksUnfinished('Öffne Firefox und')).toBe(true);
    expect(looksUnfinished('Öffne Firefox und dann')).toBe(true);
    expect(looksUnfinished('Öffne Firefox, äh')).toBe(true);
    expect(looksUnfinished('Öffne Firefox und suche das Wetter.')).toBe(false);
    expect(looksUnfinished('Öffne den Mund')).toBe(false);
  });

  it('Japanese (words glued, punctuation of its own)', () => {
    expect(looksUnfinished('Firefoxを開いて、それから')).toBe(true);
    expect(looksUnfinished('Firefoxを開いてそれから')).toBe(true);
    expect(looksUnfinished('Firefoxを開いて、えっと')).toBe(true);
    expect(looksUnfinished('Firefoxを開いて…')).toBe(true);
    expect(looksUnfinished('Firefoxを開いてください。')).toBe(false);
    expect(looksUnfinished('Firefoxを開いて')).toBe(false);
  });

  it('Arabic', () => {
    expect(looksUnfinished('افتح المتصفح و')).toBe(true);
    expect(looksUnfinished('افتح المتصفح ثم')).toBe(true);
    expect(looksUnfinished('افتح المتصفح، يعني')).toBe(true);
    expect(looksUnfinished('افتح المتصفح؟')).toBe(false);
    expect(looksUnfinished('افتح المتصفح')).toBe(false);
  });

  it('other languages: a few', () => {
    expect(looksUnfinished('Abre Firefox y')).toBe(true);
    expect(looksUnfinished('Apri Firefox e poi')).toBe(true);
    expect(looksUnfinished('Abra o Firefox e depois')).toBe(true);
    expect(looksUnfinished('Открой браузер и')).toBe(true);
    expect(looksUnfinished('打开火狐，然后')).toBe(true);
    expect(looksUnfinished('파이어폭스 열고 그리고')).toBe(true);
    expect(looksUnfinished('파이어폭스 열어')).toBe(false); // Korean "어" only as a word of its own
    expect(looksUnfinished('ब्राउज़र खोलो और')).toBe(true);
  });

  it('nothing, or punctuation only, is not "unfinished"', () => {
    expect(looksUnfinished('')).toBe(false);
    expect(looksUnfinished('...')).toBe(false);
    expect(looksUnfinished('  ')).toBe(false);
  });

  it('every shipped language contributes continuations', () => {
    expect(continuationPhrases().length).toBeGreaterThan(100);
    expect(endsWithContinuation('so')).toBe(true);
  });
});

describe('joinUtterances', () => {
  it('one sentence from the two parts', () => {
    expect(joinUtterances('Est-ce que tu peux lancer Firefox et...', 'Fais la recherche sur les musées.')).toBe(
      'Est-ce que tu peux lancer Firefox et fais la recherche sur les musées.',
    );
    expect(joinUtterances('Open Firefox and', 'I want the weather.')).toBe('Open Firefox and I want the weather.');
    expect(joinUtterances('Open Firefox, um', 'USB settings')).toBe('Open Firefox, um USB settings');
    expect(joinUtterances('Firefoxを開いて、それから', '天気を調べて。')).toBe('Firefoxを開いて、それから天気を調べて。');
    expect(joinUtterances('', 'b')).toBe('b');
  });
});
