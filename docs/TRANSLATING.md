# Translating OpenDive

OpenDive's interface is in English (the default and the fallback), French, Spanish, Portuguese (Brazil),
German, Italian, Chinese (Simplified), Japanese, Korean, Hindi, Russian and Arabic. English and French are
written by the project; the ten others are machine translations that no native speaker has reviewed yet:
corrections are welcome (edit the files below, or open an issue with a screenshot). Any other language is
added with **data files only**: one registry entry and one folder. No code changes, no build
configuration: the web UI, the native tray menu, the launcher file and the voice mode pick the new
files up by themselves.

## 1. What to create for one language

| File | What it holds |
|---|---|
| `packages/core/src/i18n/languages.json` | one entry in `languages` (see below) |
| `apps/desktop/src/locales/<code>/common.json` | product name, tray menu, launcher (desktop entry) texts |
| `apps/desktop/src/locales/<code>/panel.json` | the floating panel: composer, cards, steps, voice strip, errors |
| `apps/desktop/src/locales/<code>/settings.json` | the Settings window shell (sidebar, page names) |
| `apps/desktop/src/locales/<code>/settingsPages.json` | every Settings page and the first-run wizard |
| `apps/desktop/src/locales/<code>/voice.json` | the spoken command words of the voice mode (lists, not sentences) |

`<code>` is the BCP 47 tag of the registry entry, spelled exactly the same (`de`, `pt-BR`, `zh-CN`).
Start from a copy of `apps/desktop/src/locales/en/` and translate the values; never rename a key.

### The registry entry

```json
{ "code": "de", "nativeName": "Deutsch", "englishName": "German", "dir": "ltr", "speech": "de", "scripts": ["Latin"], "complete": false }
```

- `nativeName`: the language in its own name, as the language list shows it ("Deutsch", "日本語", "العربية").
- `dir`: `rtl` for Arabic, Hebrew, Persian, Urdu; `ltr` otherwise.
- `speech`: the language code given to speech recognition (`pt` for `pt-BR`, `zh` for `zh-CN`).
- `scripts`: the Unicode scripts a transcript in this language is written in (`Latin`, `Cyrillic`,
  `Han`, `Hiragana`, `Katakana`, `Hangul`, `Arabic`, `Devanagari`…). A transcript mostly in another
  script is treated as noise by the voice mode.
- `complete`: leave `false` while translating. An incomplete language is hidden from the language
  list (missing strings would show in English); set `true` when every key is translated and
  reviewed — the completeness test then requires every key.

The first wave (Spanish `es`, Portuguese (Brazil) `pt-BR`, German `de`, Italian `it`, Chinese
Simplified `zh-CN`, Japanese `ja`, Korean `ko`, Russian `ru`, Arabic `ar` (right-to-left), Hindi `hi`)
is shipped (`complete: true`, December 2026). The label of the language control, "Language · Langue",
stays bilingual in every language on purpose (anyone can find it back), and is kept left to right
in a right-to-left interface.

## 2. Rules for the strings

- **Placeholders** `{{name}}`, nested references `$t(namespace:key)` and tags `<0>…</0>` must stay
  exactly as in English (the test compares them). Move them where the grammar needs them.
- **Plurals** use i18next's suffixes, one key per plural category of the language
  ([CLDR rules](https://www.unicode.org/cldr/charts/latest/supplemental/language_plural_rules.html)):
  English `_one`/`_other`; French `_one`/`_many`/`_other`; Russian `_one`/`_few`/`_many`/`_other`;
  Arabic `_zero`/`_one`/`_two`/`_few`/`_many`/`_other`; Chinese, Japanese, Korean `_other` only;
  German and Hindi `_one`/`_other`; Spanish, Italian and Portuguese `_one`/`_many`/`_other` (`_many`
  is used for millions: "1 000 000 de…"). The test tells you exactly which forms are missing or extra.
  A plural form may leave out `{{count}}` ("одна задача").
- **Never leave an empty string**: delete the key instead (English is shown) — the test rejects `""`.
- **Product terms**: `OpenDive` is never translated. Model and provider names (OpenAI, Claude,
  gpt-5.4-mini…), keyboard keys in shortcuts (`Ctrl+Space`) and file names stay as they are. The
  three modes **are** translated as short verbs, like the French interface does (Act / Guide / Ask →
  Agir / Guider / Demander): choose the shortest natural verb, they are buttons in a 440 px panel.
  "Skills" may stay in English if that is what users of the language say (French keeps "Skills").
- **Tone**: plain, direct, friendly, second person in the form the language uses with software
  (French uses "vous"). Short sentences. Say what happens, not how it is implemented.
- **Typography**: use the language's punctuation and quotes (« » in French, „ " in German, 「」 in
  Japanese); the no-break space before French « : ; ? ! » is written as a normal space or U+202F.

## 3. Strings that need special care

- **`voice.json`**: these are not translations of English words but the words a speech recogniser
  *writes* when someone says "stop", "wait", "go on", "yes", "no", "mute" in your language. Give
  several natural variants (formal and informal, with and without politeness words). All languages'
  lists are merged: a user may speak any of them. How a transcript is matched, the same in every
  script (`packages/core/src/voice/phrases.ts`):
  - the **whole** utterance must be the command ("Stop the music in Spotify" is not a stop), once its
    politeness words are removed and a repeated command collapsed ("stop, stop" = "stop"); the same
    command said twice in other words, one clause each, also counts ("Yes, sure.", "いいえ、結構です");
  - case, punctuation, apostrophes and hyphens never matter; diacritics that recognisers write or
    leave out at random do not matter either (é/e, ё/е, й/и, Arabic short vowels and hamza, ة/ه, ى/ي,
    Devanagari nukta, candrabindu, बन्द/बंद, long/short i and u, full-width letters, Traditional for
    Simplified Chinese characters). Devanagari vowel signs and Japanese dakuten **do** matter (है ≠ हाँ);
  - in Chinese, Japanese and Korean, spaces are ignored ("멈춰 주세요" = "멈춰주세요"), and
    `fillersBefore` / `fillersAfter` work glued to the command ("请停止", "止めてください"); in other
    scripts a filler must be a separate word;
  - **never put the same phrase in two opposite lists** (yes / no, stop / resume, pause / resume,
    stop / no: the test rejects it). A "don't" phrase belongs to `no`, not to `stop`: on an approval
    card, "stop" stops the whole task;
  - `noise` holds regular expressions (flags `iu`, Unicode) of what the recogniser writes over silence
    (subtitle credits, "thanks for watching"). Write "not a letter" as `[^\p{L}\p{N}]`, never `\W` (in
    JavaScript `\W`, `\w` and `\b` only know ASCII letters, so `^\W*(спасибо)\W*$` would match any text
    ending in "спасибо"; the matcher rewrites them, the test rejects them).
  - `yesTask` ("yes for the whole task": approves a card for the rest of the task) and `autonomySupervised`,
    `autonomySemi`, `autonomyFull` (the autonomy levels: "supervised mode", "semi-autopilot", "full
    autopilot"; full autopilot then waits for a spoken yes / no). Whole utterances, like the commands.
  - `continuations` (required, not commands): the conjunctions and hesitations a sentence ENDS on when
    the speaker pauses before going on ("and", "and then", "um" / "et", "et puis", "euh" / "und",
    "äh" / "それから", "えっと"). In conversation mode a request ending on one of them (or on "…", a
    comma or a dash) waits up to 1.5 s for the rest and is joined with it into one request
    (`packages/core/src/voice/continuation.ts`). Matched as whole final words (in Chinese and
    Japanese also glued, from two characters); avoid words that often end a complete request.
  - Check the words with a real recogniser: `e2e/lib/voice-words-bench.ts` (synthesises natural
    utterances of each command, transcribes them with two OpenAI models given your speech code, and
    reports any transcript the matcher misses). When a recogniser writes a form your list lacks
    (a homophone, a common misspelling), add that form.
- **Short labels with a width limit** (keep them about as long as English, or shorter):
  `panel.json` → `mode.*` (mode buttons), `header.*` (header button tooltips are long, labels short),
  `status.*` (status pill), `composer.switchToVoice` / `switchToText`, the voice strip `voice.conversation.*`
  labels; `common.json` → `tray.*` (tray menu); `settings.json` → `pages.*` (sidebar). Settings rows
  wrap, so their hints may be longer.
- **Spoken phrases** (`panel.json` → `voice.conversation.*Spoken`) are read aloud by text-to-speech in
  the user's spoken language: write them to be heard (no symbols, no abbreviations).
- **Launcher texts** (`common.json` → `launcher.*`) appear in the desktop's application menu;
  `keywords` is a `;`-separated list ending with `;`.
- **Release notes** are not translated by this process: the "What's new" view shows English for any
  language other than English and French (they come from `CHANGELOG.md` / `CHANGELOG.fr.md`).
- **Whole sentences only.** Every message is one string with named placeholders; the code never glues
  translated pieces together. Where the grammar changes with the case, there is one key per case
  (`voice.conversation.needsModelsStt` / `needsModelsTts` / `needsModelsBoth`; `errors.roleRefused.*`
  per role; `errors.llm.<code>_unnamed` when the provider's name is unknown). A command or a value
  inside a sentence is a placeholder, sometimes inside a tag (`<0>{{command}}</0>`): put it where your
  grammar wants it. `errors.modelIssue.text` joins three whole sentences (`{{role}} {{reason}} {{fix}}`):
  write the separator your script uses (Chinese and Japanese: no space).
- **Numbers, money, units, dates** are formatted by the code in your language (`Intl`, see
  `apps/desktop/src/i18n/format.ts`): placeholders such as `{{ms}}`, `{{pct}}`, `{{cost}}` arrive
  already formatted ("1 280", "3,5"). Keep the unit word that follows a placeholder in your string
  ("{{ms}} мс"). Digits are Latin in every language, Arabic included. What stays as is, in every
  language: key names and shortcuts (`Ctrl+Space`), commands, file names, model ids, URLs, versions,
  `USD` as a unit, `px` and `fps`. In right-to-left text, sizes ("1280×720"), step counts ("3/50") and
  clocks are kept left to right by the code.

## 4. Check your work

```bash
npm test -w @opendive/desktop -- src/i18n     # completeness, placeholders, plural forms, empty strings, voice.json shape
npm test -w @opendive/core -- test/voice/phrases.test.ts
```

For a language marked `complete: false` the test only checks what exists (no extra key, same
placeholders, all plural forms of a plural key you started). Mark it `complete: true` to make every
missing key a failure, or run it strict without changing the registry:
`OPENDIVE_I18N_STRICT=1 npm test -w @opendive/desktop -- src/i18n`.

`complete: true` means more than "every key is there": a language is switched on only after its
screens were looked at (no raw key, no English left, nothing cut or overflowing, right direction,
every glyph drawn) — see below. The core tests also check `voice.json` on realistic transcripts of
each language (`packages/core/test/voice/phrases-languages.test.ts`): add yours there.

### Preview a language

- Run the app (`npm run dev -w @opendive/desktop` for the web UI in a browser, or a debug build), then
  in Settings → General pick the language. In the dev server incomplete languages are listed, marked
  "translation incomplete". In a built app, open the web inspector of the Settings window and run
  `localStorage.setItem('opendive.i18n.showIncomplete', '1')`, then reopen Settings.
- Every screen at once, without a build: start the dev server
  (`npm run dev -w @opendive/desktop -- --host 127.0.0.1 --port 1493 --strictPort`), then
  `node scripts/i18n-tour.mjs --out <dir> <code>…` drives headless Chrome through the panel (welcome,
  a running task with its question and approval, done, takeover with its countdown, error, the voice
  strip listening / speaking / muted, the collapsed bar) and every Settings page (scrolled, the
  language list open, the first two wizard steps). It writes the screenshots and a `report.json`
  (raw keys, English leftovers, cut text, whether the status row fits at 440 px);
  `python3 -I scripts/i18n-report.py <dir>` summarises it, `scripts/i18n-sheet.py` makes contact
  sheets. Look at the pictures: missing glyphs and wording are for a human.
- In the real app, `scripts/e2e.sh 22` switches to every shipped language through the language
  control and checks the panel, three Settings pages and the tray menu (screenshots in
  `e2e/out/22-languages/`).
- Layout checks without a translation: the pseudo-locales `en-XA` (every string about 40 % longer,
  accented, in ⟦brackets⟧ so a cut shows) and `ar-XB` (English laid out right to left) are listed while
  previewing. `scripts/e2e.sh 21` takes screenshots of the panel, Settings and the wizard in both
  (`e2e/out/21-i18n-layout/`).
- Fonts: Chinese, Japanese, Korean, Arabic, Devanagari and Cyrillic come from the system fonts
  (Linux: `fonts-noto-core` and `fonts-noto-cjk`, installed on a standard Ubuntu desktop).

## 5. Size of the work (English source, December 2026)

1 337 strings, about 7 500 words: `settingsPages.json` 837 strings / 5 491 words, `panel.json` 371 /
1 807, `common.json` 19 / 34, `settings.json` 21 / 28, `voice.json` 89 short phrases / 156 words. Twelve
keys are plurals (more forms in Russian and Arabic).
