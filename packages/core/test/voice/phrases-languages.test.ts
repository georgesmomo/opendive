/**
 * The spoken command words of every shipped language (apps/desktop/src/locales/<lang>/voice.json,
 * registered by test/setup.ts as the app does), on realistic transcripts: the command alone, with a
 * politeness word (glued to it in Chinese, Japanese and Korean), inside a longer sentence (must NOT
 * be a command), and what recognisers write over silence (noise). See docs/TRANSLATING.md.
 */
import { describe, expect, it } from 'vitest';
import { foldText } from '../../src/voice/wake';
import { isMuteCommand, isNoiseTranscript, taskCommand, type TaskCommand } from '../../src/voice/isolation';
import { commandKeys, isResumeCommand, isStopCommand, phraseKey, unicodePattern } from '../../src/voice/phrases';

type Cmd = TaskCommand | 'mute' | null;
/** [transcript, expected command] — stop/pause/resume while a task runs, yes/no on a confirmation card. */
type Case = [string, Cmd];

const TASK: TaskCommand[] = ['stop', 'pause', 'resume'];
const CONFIRM: TaskCommand[] = ['stop', 'yes', 'no'];
function heard(text: string): Cmd {
  if (isMuteCommand(text)) return 'mute';
  return taskCommand(text, TASK) ?? taskCommand(text, ['yes', 'no']);
}

const LANGS: Record<string, { commands: Case[]; notCommands: string[]; noise: string[]; speech: string[]; lang: string }> = {
  en: {
    lang: 'en',
    commands: [['Stop!', 'stop'], ['Please stop.', 'stop'], ['OK, stop now.', 'stop'], ['Wait a second.', 'pause'], ['Go on.', 'resume'], ['Yes, please.', 'yes'], ['No thanks.', 'no'], ['Mute the mic.', 'mute'], ['Stop, stop, stop.', 'stop']],
    notCommands: ['Stop the music in Spotify.', "Don't stop until the page is loaded.", 'Can you wait for the download and then open it?', 'Yes I want the blue one and the red one.'],
    noise: ['Thanks for watching!', 'Thank you.', 'Subtitles by the Amara.org community', 'Hmm...'],
    speech: ['Open the calculator and add twelve and thirty.'],
  },
  fr: {
    lang: 'fr',
    commands: [['Arrête !', 'stop'], ['Arrête, s’il te plaît.', 'stop'], ['Euh, attends.', 'pause'], ['Vas-y, reprends.', 'resume'], ['Reprends.', 'resume'], ['Oui.', 'yes'], ['Non merci.', 'no'], ['Coupe le micro, stp.', 'mute']],
    notCommands: ['Arrête la musique dans Spotify.', 'N’arrête pas avant la fin du téléchargement.', 'Attends que la page soit chargée puis clique.'],
    noise: ['Sous-titres réalisés par la communauté d’Amara.org', 'Merci.', 'Merci d’avoir regardé cette vidéo !'],
    speech: ['Ouvre la calculatrice et ajoute douze et trente.'],
  },
  es: {
    lang: 'es',
    commands: [['¡Para!', 'stop'], ['Para, por favor.', 'stop'], ['Detente ya.', 'stop'], ['Espera un momento.', 'pause'], ['Continúa.', 'resume'], ['Sí, claro.', 'yes'], ['No, gracias.', 'no'], ['Silencia el micrófono.', 'mute']],
    notCommands: ['Para mañana necesito un informe completo.', 'No pares hasta que termine la descarga.', 'Espera a que cargue la página y luego haz clic.'],
    noise: ['¡Gracias por ver el video!', 'Subtítulos realizados por la comunidad de Amara.org', 'Gracias.'],
    speech: ['Abre la calculadora y suma doce y treinta.'],
  },
  'pt-BR': {
    lang: 'pt',
    commands: [['Pare!', 'stop'], ['Para, por favor.', 'stop'], ['Espera um pouco.', 'pause'], ['Continua.', 'resume'], ['Sim, por favor.', 'yes'], ['Não, obrigado.', 'no'], ['Silencie o microfone.', 'mute']],
    notCommands: ['Para amanhã preciso de um relatório.', 'Não pare até terminar o download.', 'Espere a página carregar e depois clique.'],
    noise: ['Obrigado por assistir!', 'Legendas pela comunidade Amara.org', 'Inscreva-se no canal!'],
    speech: ['Abra a calculadora e some doze e trinta.'],
  },
  de: {
    lang: 'de',
    commands: [['Stopp!', 'stop'], ['Bitte stopp.', 'stop'], ['Hör auf, bitte.', 'stop'], ['Warte mal.', 'pause'], ['Mach weiter.', 'resume'], ['Ja, bitte.', 'yes'], ['Nein danke.', 'no'], ['Mikrofon aus.', 'mute']],
    notCommands: ['Stopp die Musik in Spotify.', 'Hör nicht auf, bevor der Download fertig ist.', 'Warte, bis die Seite geladen ist, und klicke dann.'],
    noise: ['Untertitel im Auftrag des ZDF, 2021', 'Vielen Dank fürs Zuschauen!', 'Danke.'],
    speech: ['Öffne den Rechner und addiere zwölf und dreißig.'],
  },
  it: {
    lang: 'it',
    commands: [['Fermati!', 'stop'], ['Fermati, per favore.', 'stop'], ['Aspetta un attimo.', 'pause'], ['Continua.', 'resume'], ['Sì, grazie.', 'yes'], ['No, grazie.', 'no'], ['Disattiva il microfono.', 'mute']],
    notCommands: ['Ferma la musica su Spotify.', 'Non fermarti finché il download non è finito.', 'Aspetta che la pagina sia caricata e poi clicca.'],
    noise: ['Sottotitoli creati dalla comunità Amara.org', 'Grazie per la visione!', 'Grazie.'],
    speech: ['Apri la calcolatrice e somma dodici e trenta.'],
  },
  'zh-CN': {
    lang: 'zh',
    commands: [['停止。', 'stop'], ['请停止。', 'stop'], ['停下来吧。', 'stop'], ['停止 停止', 'stop'], ['暂停一下。', 'pause'], ['等一下。', 'pause'], ['继续。', 'resume'], ['请继续吧。', 'resume'], ['好的。', 'yes'], ['是的。', 'yes'], ['不要。', 'no'], ['关闭麦克风。', 'mute']],
    notCommands: ['不要停止下载，等它完成。', '停止播放音乐然后打开浏览器。', '请继续打开下一个文件并保存。'],
    noise: ['谢谢观看！', '字幕由Amara.org社区提供', '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目'],
    speech: ['打开计算器，把十二和三十加起来。'],
  },
  ja: {
    lang: 'ja',
    commands: [['止めて。', 'stop'], ['止めてください。', 'stop'], ['ストップ！', 'stop'], ['すみません、止めてください。', 'stop'], ['ちょっと待って。', 'pause'], ['続けてください。', 'resume'], ['はい。', 'yes'], ['いいえ。', 'no'], ['マイクをミュートして。', 'mute']],
    notCommands: ['音楽を止めてからブラウザを開いて。', 'ダウンロードが終わるまで止めないでください。', 'ページが読み込まれるまで待ってからクリックして。'],
    noise: ['ご視聴ありがとうございました', 'チャンネル登録よろしくお願いします', 'えーと…'],
    speech: ['電卓を開いて十二と三十を足して。'],
  },
  ko: {
    lang: 'ko',
    commands: [['멈춰!', 'stop'], ['멈춰 주세요.', 'stop'], ['멈춰주세요.', 'stop'], ['그만해.', 'stop'], ['잠깐만요.', 'pause'], ['계속해 주세요.', 'resume'], ['계속해주세요', 'resume'], ['네.', 'yes'], ['아니요.', 'no'], ['마이크 꺼 주세요.', 'mute']],
    notCommands: ['음악을 멈추고 브라우저를 열어 줘.', '다운로드가 끝날 때까지 멈추지 마세요.', '페이지가 열릴 때까지 기다렸다가 클릭해 줘.'],
    noise: ['시청해 주셔서 감사합니다.', '구독과 좋아요 부탁드립니다.', 'MBC 뉴스 김지경입니다.'],
    speech: ['계산기를 열고 십이 더하기 삼십을 해 줘.'],
  },
  hi: {
    lang: 'hi',
    commands: [['रोको!', 'stop'], ['रुक जाओ।', 'stop'], ['कृपया रोको।', 'stop'], ['ज़रा रुको।', 'pause'], ['जरा रुको', 'pause'], ['जारी रखो।', 'resume'], ['हाँ।', 'yes'], ['हां जी', 'yes'], ['नहीं।', 'no'], ['माइक बंद करो।', 'mute']],
    notCommands: ['गाना रोको और फिर ब्राउज़र खोलो।', 'डाउनलोड पूरा होने तक मत रुको।', 'यह फ़ाइल है।'],
    noise: ['देखने के लिए धन्यवाद', 'चैनल को सब्सक्राइब करें', 'धन्यवाद।'],
    speech: ['कैलकुलेटर खोलो और बारह और तीस जोड़ो।'],
  },
  ru: {
    lang: 'ru',
    commands: [['Стоп!', 'stop'], ['Остановись, пожалуйста.', 'stop'], ['Стоп, стоп.', 'stop'], ['Пауза.', 'pause'], ['Подожди.', 'pause'], ['Продолжай.', 'resume'], ['Да.', 'yes'], ['Нет, спасибо.', 'no'], ['Выключи микрофон.', 'mute']],
    notCommands: ['Останови музыку и открой браузер.', 'Не останавливайся, пока загрузка не закончится.', 'Подожди, пока страница загрузится, и нажми.', 'Привет, спасибо'],
    noise: ['Спасибо за просмотр!', 'Субтитры сделал DimaTorzok', 'Продолжение следует...'],
    speech: ['Открой калькулятор и сложи двенадцать и тридцать.'],
  },
  ar: {
    lang: 'ar',
    commands: [['توقف!', 'stop'], ['توقف من فضلك.', 'stop'], ['توقّف الآن', 'stop'], ['انتظر لحظة.', 'pause'], ['استمر.', 'resume'], ['نعم.', 'yes'], ['لا، شكراً.', 'no'], ['اكتم الميكروفون.', 'mute']],
    notCommands: ['أوقف الموسيقى ثم افتح المتصفح.', 'لا تتوقف حتى ينتهي التحميل.', 'انتظر حتى تُحمَّل الصفحة ثم انقر.'],
    noise: ['شكرا للمشاهدة', 'ترجمة نانسي قنقر', 'اشتركوا في القناة'],
    speech: ['افتح الآلة الحاسبة واجمع اثني عشر وثلاثين.'],
  },
};

describe.each(Object.entries(LANGS))('spoken commands: %s', (code, l) => {
  it.each(l.commands)('"%s" → %s', (text, want) => {
    expect(heard(text)).toBe(want);
  });

  it('a longer sentence that contains a command word is not a command', () => {
    for (const s of l.notCommands) expect([s, heard(s)]).toEqual([s, null]);
  });

  it('what a recogniser writes over silence is noise; a real request is not', () => {
    for (const s of l.noise) expect([s, isNoiseTranscript(s, l.lang)]).toEqual([s, true]);
    for (const s of l.speech) expect([s, isNoiseTranscript(s, l.lang)]).toEqual([s, false]);
  });

  it('a confirmation card hears yes / no (and stop), not a pause', () => {
    const yes = l.commands.find(([, c]) => c === 'yes')![0];
    const no = l.commands.find(([, c]) => c === 'no')![0];
    expect([code, taskCommand(yes, CONFIRM)]).toEqual([code, 'yes']);
    expect([code, taskCommand(no, CONFIRM)]).toEqual([code, 'no']);
  });
});

describe('matcher, every script', () => {
  it('folds diacritics only where they are diacritics', () => {
    expect(foldText('Arrête')).toBe('arrete');
    expect(foldText('Ёлка й')).toBe('елка и');
    // Arabic: short vowels, hamza, ة/ه, ى/ي
    expect(foldText('توقّفْ')).toBe('توقف');
    expect(foldText('أوقفْ')).toBe(foldText('اوقف'));
    expect(foldText('شكراً')).toBe(foldText('شكرا'));
    expect(foldText('مكتبة')).toBe(foldText('مكتبه'));
    expect(foldText('على')).toBe(foldText('علي'));
    // Devanagari vowel signs are letters: "है" (is) is not "हाँ" (yes); nukta and candrabindu are spelling variants
    expect(foldText('है')).not.toBe(foldText('हाँ'));
    expect(foldText('हाँ')).toBe(foldText('हां'));
    expect(foldText('ज़रा')).toBe(foldText('जरा'));
    // Japanese dakuten are kept (か ≠ が); full-width forms are folded
    expect(foldText('が')).not.toBe(foldText('か'));
    expect(foldText('ＳＴＯＰ')).toBe('stop');
    // Hindi spelling variants recognisers write (seen with whisper-1): बन्द / बंद, रूको / रुको
    expect(foldText('माइक बन्द करो')).toBe(foldText('माइक बंद करो'));
    expect(foldText('रूको')).toBe(foldText('रुको'));
    // Traditional characters for a Simplified Chinese command (seen with both recognisers)
    expect(foldText('繼續')).toBe('继续');
    expect(foldText('關閉麥克風')).toBe('关闭麦克风');
    expect(foldText('暫停一下')).toBe('暂停一下');
    expect(foldText('好嗎')).toBe('好吗');
  });

  it('the same command in two clauses counts ("Yes, sure.", "いいえ、結構です", "네, 좋아요")', () => {
    expect(taskCommand('いいえ、結構です。', CONFIRM)).toBe('no');
    expect(taskCommand('네, 좋아요.', CONFIRM)).toBe('yes');
    expect(taskCommand('Sí, claro.', CONFIRM)).toBe('yes');
    // two different commands: neither
    expect(taskCommand('Yes, no.', CONFIRM)).toBeNull();
    expect(taskCommand('Oui, attends.', CONFIRM)).toBeNull();
  });

  it('ignores spaces inside Chinese / Japanese / Korean, keeps them elsewhere', () => {
    expect(phraseKey('停止 吧。')).toBe('停止吧');
    expect(phraseKey('멈춰 주세요')).toBe('멈춰주세요');
    expect(phraseKey('ok 停止')).toBe('ok 停止');
    expect(phraseKey('stop now')).toBe('stop now');
  });

  it('removes politeness words with or without a space, several in a row, never the whole utterance', () => {
    expect(commandKeys('请停止吧')).toEqual(expect.arrayContaining(['停止']));
    expect(commandKeys('OK please stop now')).toEqual(expect.arrayContaining(['stop']));
    expect(commandKeys('please')).toEqual(['please']);
    // a glued filler only in unspaced scripts: "pleasestop" is not "please stop"
    expect(commandKeys('pleasestop')).toEqual(['pleasestop']);
  });

  it('collapses repeats in every script', () => {
    expect(isStopCommand('stop stop stop')).toBe(true);
    expect(taskCommand('停止停止')).toBe('stop');
    expect(taskCommand('Стоп, стоп, стоп!')).toBe('stop');
  });

  it('noise patterns are Unicode: \\W written by a translator does not swallow other scripts', () => {
    expect(unicodePattern('^\\W*(thanks)\\W*$')).toBe('^[^\\p{L}\\p{N}\\p{M}]*(thanks)[^\\p{L}\\p{N}\\p{M}]*$');
    expect(new RegExp(unicodePattern('^\\W*(спасибо)\\W*$'), 'iu').test('Привет, спасибо')).toBe(false);
    expect(new RegExp(unicodePattern('^\\W*(спасибо)\\W*$'), 'iu').test('Спасибо!')).toBe(true);
    expect(new RegExp(unicodePattern('\\bstop\\b'), 'iu').test('éstop')).toBe(false);
    // "you" at the end of a Russian sentence is not the English silence transcript "you"
    expect(isNoiseTranscript('Открой браузер you', 'ru')).toBe(false);
  });

  it('stop while the assistant speaks, resume after a takeover, in non-Latin scripts', () => {
    expect(isStopCommand('别说了')).toBe(true);
    expect(isStopCommand('Хватит!')).toBe(true);
    expect(isResumeCommand('続けてください')).toBe(true);
    expect(isResumeCommand('استمر')).toBe(true);
  });
});

describe('voice.json files: no phrase means two opposite things', () => {
  it('no phrase is both yes and no, stop and resume, pause and resume, or stop and no', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const root = new URL('../../../../apps/desktop/src/locales/', import.meta.url);
    const owner = new Map<string, Map<string, string>>();
    for (const lang of readdirSync(root)) {
      const v = JSON.parse(readFileSync(new URL(`${lang}/voice.json`, root), 'utf8')) as Record<string, string[]>;
      for (const k of ['stop', 'pause', 'resume', 'yes', 'no']) for (const p of v[k] ?? []) {
        const m = owner.get(phraseKey(p)) ?? new Map<string, string>();
        m.set(k, `${lang}:${p}`);
        owner.set(phraseKey(p), m);
      }
    }
    const clashes: string[] = [];
    for (const [key, m] of owner) for (const [a, b] of [['yes', 'no'], ['stop', 'resume'], ['pause', 'resume'], ['stop', 'no'], ['stop', 'yes']]) if (m.has(a!) && m.has(b!)) clashes.push(`${key}: ${m.get(a!)} / ${m.get(b!)}`);
    expect(clashes).toEqual([]);
  });

  it('noise patterns use the documented Unicode style (no \\w, \\W or \\b)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const root = new URL('../../../../apps/desktop/src/locales/', import.meta.url);
    const bad: string[] = [];
    for (const lang of readdirSync(root)) {
      const v = JSON.parse(readFileSync(new URL(`${lang}/voice.json`, root), 'utf8')) as { noise?: string[] };
      for (const p of v.noise ?? []) if (/\\[wWb]/.test(p)) bad.push(`${lang}: ${p}`);
    }
    expect(bad).toEqual([]);
  });
});
