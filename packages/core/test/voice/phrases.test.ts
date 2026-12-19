import { afterAll, describe, expect, it } from 'vitest';
import { canonicalLanguage, LANGUAGES, languageInfo, matchLocale } from '../../src/i18n/languages';
import { parseSettings } from '../../src/settings';
import { isMuteCommand, isNoiseTranscript, taskCommand } from '../../src/voice/isolation';
import { isResumeCommand, isStopCommand, registeredVoicePhraseLanguages, registerVoicePhrases } from '../../src/voice/phrases';
import { resolveVoiceLanguage, systemSpeechLanguage } from '../../src/voice/policy';

describe('language registry (core)', () => {
  it('matches desktop locales to registered languages', () => {
    expect(matchLocale(['fr_FR.UTF-8'])?.code).toBe('fr');
    expect(matchLocale(['pt_BR.UTF-8'])?.code).toBe('pt-BR');
    expect(matchLocale(['pt_PT'])?.code).toBe('pt-BR');
    expect(matchLocale(['ja_JP.UTF-8'])?.code).toBe('ja');
    expect(matchLocale(['zh_TW.UTF-8'])).toBeUndefined();
    expect(matchLocale(['zh-Hant'])).toBeUndefined();
    expect(matchLocale(['C.UTF-8', 'POSIX'])).toBeUndefined();
    expect(matchLocale(['xx_YY', 'de_AT'])?.code).toBe('de');
    // the interface only follows a desktop language whose translation is complete
    for (const l of LANGUAGES.filter((x) => !x.complete)) expect(matchLocale([l.code], { completeOnly: true })?.code).not.toBe(l.code);
    expect(canonicalLanguage('PT_br')).toBe('pt-BR');
    expect(languageInfo('ar')?.dir).toBe('rtl');
  });

  it('general.language accepts any registered code (registry spelling) and "system", nothing else', () => {
    expect(parseSettings({ version: 1, general: { language: 'ja', languageSet: true } }).settings.general.language).toBe('ja');
    expect(parseSettings({ version: 1, general: { language: 'pt_br', languageSet: true } }).settings.general.language).toBe('pt-BR');
    expect(parseSettings({ version: 1, general: { language: 'klingon' } }).settings.general.language).toBe('en');
    expect(parseSettings({ version: 1, general: { language: 'system', languageSet: true } }).settings.general.language).toBe('system');
  });

  it('the default voice language resolves to any registered language of the desktop', () => {
    const s = (language: string) => ({ general: { language: 'en' }, voice: { language } });
    for (const [locale, speech] of [['ja_JP.UTF-8', 'ja'], ['pt-BR', 'pt'], ['zh_CN', 'zh'], ['ar_EG.UTF-8', 'ar'], ['hi_IN', 'hi'], ['ru_RU', 'ru'], ['ko_KR', 'ko']] as const) {
      expect(resolveVoiceLanguage(s('system'), locale), locale).toBe(speech);
    }
    expect(systemSpeechLanguage('nl_NL.UTF-8')).toBe('nl'); // a recogniser language outside the registry
    // "same as the interface" with a regional interface language gives its speech code
    expect(resolveVoiceLanguage({ general: { language: 'pt-BR' }, voice: { language: 'ui' } }, 'fr-FR')).toBe('pt');
  });
});

describe('spoken command words (per language files)', () => {
  it('the shipped languages are registered (test setup reads src/locales/*/voice.json)', () => {
    expect(registeredVoicePhraseLanguages()).toEqual(expect.arrayContaining(['en', 'fr']));
    expect(taskCommand('Arrête !')).toBe('stop');
    expect(taskCommand('Stop, stop, stop.')).toBe('stop');
    expect(taskCommand("S'il te plaît, attends.")).toBe('pause');
    expect(taskCommand('Oui.', ['yes', 'no'])).toBe('yes');
    expect(isStopCommand('Tais-toi.')).toBe(true);
    expect(isResumeCommand('Vas-y')).toBe(true);
    expect(isMuteCommand('Coupe le micro, stp')).toBe(true);
    expect(isNoiseTranscript('Sous-titres réalisés par la communauté d’Amara.org')).toBe(true);
    expect(isNoiseTranscript('Thanks for watching!')).toBe(true);
  });

  const before = registeredVoicePhraseLanguages();
  afterAll(() => {
    registerVoicePhrases('xx-test', {});
    expect(before.length).toBeGreaterThan(0);
  });

  it('a new language is one more file: its words work at once, in any script', () => {
    registerVoicePhrases('xx-test', {
      stop: ['Halt', 'hör auf', '止めて', 'توقف'],
      pause: ['подожди'],
      yes: ['はい'],
      mute: ['माइक बंद करो'],
      fillersBefore: ['bitte'],
      noise: ['^untertitel'],
    });
    expect(taskCommand('Halt!')).toBe('stop');
    expect(taskCommand('Bitte, hör auf.')).toBe('stop');
    expect(taskCommand('止めて。')).toBe('stop');
    expect(taskCommand('توقف!')).toBe('stop');
    expect(taskCommand('Подожди!')).toBe('pause');
    expect(taskCommand('はい', ['yes', 'no'])).toBe('yes');
    expect(isMuteCommand('माइक बंद करो')).toBe(true);
    expect(isNoiseTranscript('Untertitel im Auftrag des ZDF')).toBe(true);
    // English and French still work next to it
    expect(taskCommand('stop')).toBe('stop');
    expect(taskCommand('arrête')).toBe('stop');
  });

  it('a transcript in a script the spoken language does not use is noise (scripts from the registry)', () => {
    expect(isNoiseTranscript('대쓰 대쓰 고맙습니다 여러분', 'fr')).toBe(true);
    expect(isNoiseTranscript('明日の天気を教えて', 'ja')).toBe(false);
    expect(isNoiseTranscript('Какая завтра погода', 'ru')).toBe(false);
    expect(isNoiseTranscript('Какая завтра погода', 'ja')).toBe(true);
    expect(isNoiseTranscript('ما هو الطقس غدا', 'ar')).toBe(false);
    expect(isNoiseTranscript('कल मौसम कैसा रहेगा', 'hi')).toBe(false);
    expect(isNoiseTranscript('Open YouTube please', 'zh')).toBe(false);
  });
});
