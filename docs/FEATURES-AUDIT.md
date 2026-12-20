# Feature audit — every control a user can see or invoke (Lot A, 17–18 Dec 2026)

Goal: every control is clicked for real in the app, its effect is observed, and it is either proven
to work, fixed, or disabled with an honest explanation. Voice controls belong to Lot V2. The GNOME
items listed in the brief (collapse, Settings placement, French app names, onboarding) belong to Lot G.

How it was tested:

- **X11 sandbox** (Xvfb + openbox, French desktop, private D-Bus and AT-SPI). Each control is
  found by its role and accessible name in the accessibility tree (`e2e/lib/ui.sh`), then clicked
  or typed with the real mouse and keyboard (xdotool / XTest). The model is a simulated
  OpenAI-compatible server (`e2e/handlers/controls.ts`); one keyword per behaviour.
- **Effects** are read where the user or the model would see them:
  - the accessibility tree and screenshots (read by a person);
  - the app's audit log (`history.sqlite3`);
  - what the model received (`chat.jsonl`: tools offered, observation text, image type and size, system prompt);
  - `settings.json`, files on disk, window state (`xprop`);
  - a fake `xdg-open` for links and folders.
- **Tray menu**: clicked through a StatusNotifier host on the sandbox bus (`e2e/lib/sni_watcher.py`).
  It uses the same D-Bus protocol as GNOME's AppIndicator extension: `org.kde.StatusNotifierWatcher` and `com.canonical.dbusmenu`.
- **Real model**: OpenAI `gpt-5.4-mini` through the local relay `e2e/real-model/openai-proxy.mjs`.
  The app only has a placeholder key.
- **GNOME Wayland**: a headless gnome-shell with Mutter input (`scripts/wayland-e2e.sh`).

Scenarios (permanent):

| Scenario | Runs with | What it covers |
|---|---|---|
| `e2e/scenarios/14-panel-controls.sh` | `scripts/e2e.sh 14` | Every panel control |
| `e2e/scenarios/15-tray-cli-keys.sh` | `scripts/e2e.sh 15` | Tray menu, every CLI flag, global shortcuts, rebinding |
| `e2e/scenarios/17-settings.sh` | `scripts/e2e.sh 17` | Settings, control by control, effect and restart |
| `e2e/scenarios/19-new-conversation.sh` | `scripts/e2e.sh 19` | "New conversation": button, tooltip, Ctrl+N, `--new`, running-task rule, what the model receives, history rows |
| `e2e/scenarios/18-real-features.sh` | `scripts/e2e-real-features.sh` (key wrapper) | Real OpenAI: modes, tools, skill, confirmation, budget, model-issue fix |
| `e2e/wayland/controls.sh` | `scripts/wayland-e2e.sh controls` | Main panel controls under GNOME |

Result legend:

- **OK**: clicked and the effect was observed.
- **FIXED**: was broken, fixed, then observed working.
- **NOT BUILT**: the control is now disabled or hidden, with the reason shown in the UI.
- **V2 / G**: owned by another lot.
- **UNIT**: only unit or integration tests, not clicked.
- **NOT TESTED**: with the reason.

## Panel

| Control | Expected | How tested | Result | Fix / decision |
|---|---|---|---|---|
| Pin / unpin (header) | Keeps the panel above other windows; follows the tray and Settings | 11 (xprop `ABOVE`), 15 (tray ↔ pin button) | OK | — |
| Minimize (header) | Minimizes; `--toggle` / `--show` restore it | 11 (WM_STATE Iconic → Normal) | OK | — |
| Settings (header) | Opens Settings | 11, 14 | OK | — |
| Collapse / expand | Hides or shows the conversation | 11 (X11 height) | OK on X11, G on GNOME | Lot G |
| Hide to tray (header) | Hidden; `--show` / tray brings it back | 11, 15 | OK | — |
| Drag the header | Moves the panel, kept on screen | 11 | FIXED | A plain click on the header (`data-tauri-drag-region`) put the window manager in its keyboard "move" mode, which ate the next key (the first Escape of a double Escape: `scripts/focus-stress.sh x11 … escheader` 0/20 before, 50/50 after). The move now starts only once the pointer moves with the button held (`PanelView.tsx`) |
| Keyboard focus of the panel | A click on the message box always gives it the keyboard; keys typed on a header button, after closing the Settings, or while the panel boots land in the message box; the box looks focused only when the window has the keyboard | `scripts/focus-stress.sh` (X11 50 attempts per sequence, GNOME 20), unit `typeahead.test.ts` | FIXED | Before: typed text lost after a header button or the Settings gear (0/20), and at start-up (0/20). Type-ahead (`typeahead.ts`, `index.html`), panel shown once its page has loaded (`lib.rs`), `panel_claim_keyboard` on a click in the message box (`windows.rs`) |
| Status pill and detail | Prêt, Réflexion, En pause, « tâche arrêtée »… | 14 (En pause, Prêt after Stop), 12 | OK | — |
| Step counter (« Étape N · 0:01 ») | Counts the current task | 14, screenshot `07b-third-task.png` | FIXED | It counted the steps of earlier stopped or failed tasks (it showed « Étape 8 » at the start of a new task). It now stops at the message that started the task (`PanelView.tsx`, `transcript.ts` `startsTask`) |
| Model chip | Opens Settings › Modèles | 14 | OK | — |
| Version label (header, `v0.2.0` + `dev` badge on debug builds) | Always visible next to the name, collapsed bar and expanded panel, equals `VERSION`; tooltip = full build line; click opens Settings › À propos; hidden below 400 px width | 14 (collapsed, expanded, click → À propos, header buttons still found), 17 (dark theme), screenshots `01b/01c/01d` | OK | New (versioning lot) |
| « OpenDive a été mis à jour en X » strip | Shown once for a profile whose `lastSeenVersion` is older (or missing on a finished profile); « Voir les nouveautés » opens À propos; never again after being seen | 14 (profile set to 0.1.0, restart, link, restart again), screenshot `15-update-strip.png` | OK | New |
| Welcome suggestions | Fill the composer, do not send | 14 | OK | — |
| Empty-state shortcut keycaps | Show the keys that really work | code + unit | FIXED | « Esc+Esc » was shown even when double Escape was off; it now shows the stop shortcut instead (`EmptyState.tsx`) |
| Mode switcher Agir / Guider / Demander | Guide and Ask offer no acting tool | 14 (`chat.jsonl` tools), Wayland controls, 18 real | OK | — |
| Capture badge | Shows « Vidéo » in video mode (not clickable, tooltip) | 17, screenshot `04b-video-badge.png` | OK | — |
| Composer: Envoyer, Entrée | Sends | 14 | OK | — |
| Composer: Envoyer with empty text | Sends nothing | 14 | OK | — |
| Composer: Maj+Entrée | New line, not sent | 14 | OK | — |
| Composer: history ↑ / ↓ | Each ↑ goes one message further back | 14 | FIXED | The second ↑ did nothing (the caret had to be at position 0 first): a recalled, unchanged message now moves through history like a shell (`Composer.tsx`) |
| `/` skills menu (open, ↓, Entrée, Échap) | Lists the skills, inserts, closes | 14 | OK | Built-in skill names and descriptions are English in the French UI (content, not UI) |
| Steering text while a task runs | Added to the running task | code + core tests | UNIT | Typing while a confirmation is open denies it (by design, visible on the card) |
| Step line (expand details) | Shows the tool, input, result | 14 (`expanded` state + screenshot `11-step-details.png`) | OK | There is no copy button (text is selectable); not built, not offered |
| Question card: choice button | Answer reaches the model | 14, Wayland | OK | — |
| Question card: typed answer + Répondre | Answer reaches the model | 14 | OK | — |
| Confirmation: Autoriser / Refuser buttons | Approve / deny | 14, Wayland, 18 real, 23 | OK | — |
| Confirmation: Y / N keys | Approve / deny | 03, 23 | OK | — |
| Confirmation: "Allow for this task" / "Always allow this kind" | The kind stops asking for the task / for good (Settings → Safety lists it, Revoke) | 23, unit | BUILT (0.6.0) | Never offered for payment and credentials; "always" saved before the answer reaches the session |
| Confirmation: one card per command | `ls ~` typed + Enter never asks; `rm …` asks once, at Enter, whole command on the card ("Run this command", app, kind) | 23, unit (classifier table, 80+ lines) | BUILT (0.6.0) | Was two cards for `ls ~` (owner's session 89a383921ef7, model-declared "shell") |
| Autonomy pill (panel footer) + chooser | Level at a glance; Supervised / Semi apply at once; Full opens the confirmation | 23 (en, fr, de, ar, ja), unit | BUILT (0.6.0) | The capture badge became an icon (label in video mode only) to make room at 440 px |
| Full autopilot confirmation | Warning the first time, "I understand" required, Cancel focused, scope + time limit | 23, unit | BUILT (0.6.0) | — |
| Full autopilot indicators | Amber strip under the header + amber frame; amber screen edge + badge on the overlay while acting | 23 (screenshots) | BUILT (0.6.0) | Overlay badge only while the agent works (the overlay window is hidden when idle) |
| Autonomy: tray submenu, `opendive --autonomy`, voice commands | Same as the panel; full always asks (panel or spoken yes) | 23 (CLI), unit (voice, CLI parse) | BUILT (0.6.0) | Tray submenu not clicked in a test (no tray in the X11 sandbox), only built and labelled |
| Pause / Reprendre (status line) | Nothing happens while paused; continues after | 14, Wayland | OK | — |
| Stop button | Stops the task | 14, Wayland, Wayland `stop` | OK | — |
| Double Échap | Stops while the panel has the focus | 14 | OK | The Settings hint said "while a task runs"; it now says "in the panel; elsewhere use the stop shortcut" |
| Takeover card Reprendre / Stop | — | 12 | OK | — |
| Error card Réessayer | Sends the task again | 14 (HTTP 500 → card in French → Réessayer → done) | FIXED | It re-sent the newest user item, which could be the answer to a question or a mid-task instruction. It now re-sends the message that started the task (`transcript.ts` `lastUserText`) |
| Error card Ouvrir les réglages | Opens Settings | 14 | OK | — |
| Error texts | In the user's language | 14, unit | FIXED | "The model kept repeating a failing action…" and "Screen capture failed" were English in the French UI. They now carry a code (`loop.failure`, `loop.no-effect`, `capture.failed`) and are translated (`session.ts`, `model-issues.ts`) |
| Budget stop text | In the user's language | 17 | FIXED | English blocked reason plus a duplicate English assistant message. It is now one translated card (`session.ts`, `model-issues.ts`) |
| Done card (steps, duration, usage, cost) | — | 14 + screenshot `03-modes.png` | FIXED | French « 1 étapes » is now « 1 étape » (plural keys) |
| Model-issue banner, Ouvrir les réglages des modèles | Explains why the model cannot work | 14 (realtime model on a compatible server) | OK | — |
| Model-issue banner, Corriger | Rebinds a working model | 18 (real OpenAI provider) | OK | — |
| Setup banner Configurer | Opens Premiers pas | 11 | OK | — |
| Shortcut-failure notice and its link | Opens Raccourcis | code | NOT TESTED | No shortcut collision can be made in the sandbox |
| « Dernière activité » (jump to latest) | Scrolls down | code | NOT TESTED | — |
| Mic, voice strip, « Passer à la voix » | — | — | V2 | Lot V2 |
| Speech while a task runs (voice mode) | 0.3.1 default `duringTask: steer`: a sentence of the user's near voice is given to the task as a new instruction (session steering, like a typed message), shown as a user message, « Entendu, je m'adapte » in the strip; « arrête / attends / reprends », oui / non stay commands; noise, TV, babble filtered by the near-voice decision (`voice/judge.ts`); a sentence transcribed after the task ended is the next request (no more `ignored busy`). Option « Seulement les commandes » = the 0.3.0 rule | 13 `task-steer` (3 passes), `task-noise`, `task-stop`, `busy-drop` (X11 + GNOME), unit | CHANGED (Lot V3) | Lot I made it commands-only; the user found it rigid (« il faut dire attends ou arrête »). Saved 0.3.0 default migrated (`duringTaskSet`) |
| Voice strip: mic mute, spoken answers on/off (voice mode) | Two buttons with accessible names (en + fr), both persisted (`voice.micMuted`, `voice.replyAloud`); mute never stops the task; unmute by click, voice shortcut or push-to-talk key; « coupe le micro » mutes; option « Couper le micro pendant que l'agent travaille »; speaker off stops the playing answer at once, answers in text, mic stays open | 13 `task-controls`, `human` (X11 + GNOME), unit | BUILT (Lot V3) | — |
| Every turn answered aloud (voice mode) | Final summaries, answers, questions, « C'est fait. » for a task ending without text, errors, confirmation cards | 13 `task-steer`, `task-controls` (speaker recording transcribed back), unit | FIXED (Lot V3) | Cause: an answer to `ask_user` was emitted as a `text` user message, and the conversation spoke only after `voice` turns: every task that asked a question ended silently (user log 18/12 22:05:03, 22:07:03, 22:09:19) |
| New conversation (header button, Ctrl+N, `opendive --new`) | Closes the session in the history (title, tokens, cost, end time), empties transcript + model context + counters, welcome screen back, composer focused | 19 (X11), `wayland/controls.sh`, unit | BUILT | Was NOT BUILT: the conversation grew until a restart. While a task runs, is paused or waits for an answer, the panel asks "Arrêter et commencer" / "Annuler" (Esc = Cancel) and stops nothing before the answer; a pending question or confirmation card does not survive. Disabled (aria-disabled, tooltip explains) while the voice conversation mode is on. The previous conversation stays in Settings › History. **No tray item**: the tray menu lives in `windows.rs` (Lot G) |

## Agent tools

All ran in scenario 14 (OUTILS task, X11), each result read back from what the model received
(`tool-trace.txt`):

- `screenshot`, `list_windows`, `focus_window`
- `click` (single and double), `type_text` (text appears in the editor), `press_key` (Return makes a new line)
- `write_clipboard` then `read_clipboard` (same text back, accents included)
- `scroll`, `move_mouse`, `drag`, `wait`
- `annotate`, `clear_annotations`, `open_app`
- `ask_user` (question card), `done`

`use_skill` and `read_skill_resource` are covered by unit and integration tests and by the `/explain` run. With the real model (18): typing, opening an app, clicks, keys and scrolling, annotations in Guide, no action in Ask.

On GNOME Wayland (from the code): `list_windows` returns an empty list and `focus_window` fails. These are known limits of the Wayland backend (`apps/mod.rs`), already documented in `TESTING.fr.md`.

There is no shell tool and no file tool: see the shell switch below.

Added by the agent-loop lot (18 Dec), see `docs/PROGRESS.md`:

| Tool / control | What it does | Proof |
|---|---|---|
| `read_page` (optionally `find`) | Whole text of the active window's document (AT-SPI, Linux), links/buttons/fields numbered `[#N role "label" → url]`; `find` returns only the matching lines plus the numbered items; an app without a document gets an explicit "NO PAGE TEXT" result (read the screenshot instead) that never counts as progress | `scripts/wayland-e2e.sh search` with `SEARCH_BROWSER=firefox|chrome` (mock and real model, GNOME Wayland and X11), `e2e/lib/chrome-a11y-probe.sh`, unit tests `progress.test.ts`, `linux_page.rs` |
| `activate_item` | Default action of item `#N` (follow link, press button) or focus (fields); numbers void after use | same |
| `open_url` | Ctrl+L, address, Enter in the focused window (http(s)/about/file only) | unit tests; used by the real model in search runs |
| `note` | Findings kept for the task, shown (as data) in the system prompt | unit tests, real runs |
| Progress monitor | "did NOT change" feedback after actions, nudge after 6 steps without progress, final report + stop after 12 | `progress.test.ts`, search runs (`absent`) |
| Panel header | "Étape N/max · cost · time" while a task runs | seen on `12-takeover` captures |
| Takeover | settle before acting, sustained movement only, collision retry, automatic resume with countdown, "Rester en pause", setting Safety → "Reprendre tout seul quand j'arrête" | `takeover.test.ts`, `scripts/e2e.sh 12`, journey 11 (real) |
| Log file | `<app log dir>/opendive.log`, rotated 5 MB × 3, path in Settings → About | Rust unit tests `applog.rs`, read in sandbox runs |
| Not available | `read_page`/`activate_item` on macOS and Windows (`Unsupported`, the tools are then not offered) | code only |

## Tray menu, CLI, shortcuts (scenario 15)

| Control | Result | Note |
|---|---|---|
| Tray Hide / Show OpenDive, Always on top, Mode › Act / Guide / Ask, Settings… | OK | Labels are English (`windows.rs`, Lot G file): reported |
| Tray Pause / Resume / Stop | FIXED | While a task was paused, the panel told the tray `acting:false`, so **Resume and Stop were greyed out exactly when needed**. Fix in `controller.ts` `syncTray` + unit test; clicked in 15: Pause → Resume → Stop |
| Tray Quit | NOT TESTED | It would end the scenario; code calls `app.exit(0)` |
| Tray left click | NOT TESTED | AppIndicator sends no click on Linux (documented) |
| `--hide`, `--show`, `--toggle` (both ways), plain second launch, `--settings <page>`, `--settings=<page>`, `--shortcut cycleMode`, `--shortcut openSettings`, `--stop` (14) | OK | — |
| Tray first line « OpenDive 0.2.0 (dev) » (disabled, not translated) and tooltip | OK (menu line, 15); tooltip NOT TESTED (the StatusNotifier host does not expose it) | New |
| `--version` / `-V` / `--help` (no window, no GTK, even with an instance running; the first line of the app output and of the log file is the same build line) (14) | OK | New (`cli.rs` `early_output`, `main.rs`) |
| `--new` (idle, and while a task runs: the panel asks first) (19) | OK | New flag, same event path as `--stop` (`cli.rs`, unit test) |
| `--ptt-down`, `--ptt-up`, `--shortcut voiceToggle` | V2 | — |
| Ctrl+Espace (toggle), Ctrl+Maj+Échap (stop) | OK | X11 key grabs; GNOME limits documented |
| Rebind in Settings › Raccourcis | OK | New key works, old key is released, still works after restart |
| Effacer / Rétablir le défaut buttons of each shortcut | NOT TESTED by click | Unit tests |
| Skill hotkey from a SKILL.md `hotkey:` | FIXED | It was shown as a badge but never registered; it is now registered unless the Shortcuts page sets or clears one (`controller.ts`, unit test) |
| GNOME custom-shortcut buttons, portal binding | G / NOT TESTED | Need a real GNOME settings daemon |

## Settings (scenario 17, unless noted)

| Page › control | Effect checked | Result | Fix / decision |
|---|---|---|---|
| Language, Theme | Live switch, kept after restart | OK (11, 20) | Since 0.4.2: English by default on any desktop (an old unchosen "system" is migrated to English, a deliberate choice is kept); both controls on the new first page **Settings → General** ("Language · Langue", every registered language in its own name, "Follow the system"); the language list is also on the first screen of the wizard; the sidebar footer shows the current language and opens General. Tray menu follows live (20). |
| Language › the twelve languages | Each shipped language picked through the real list: Settings, panel (running task, done card, approval card) and tray menu switch live; no raw key, no English leftover, every character drawable (fontconfig); back to English | OK (22) | New: es, pt-BR, de, it, zh-CN, ja, ko, hi, ru, ar shipped (machine translations, not reviewed by native speakers). Every panel state and Settings page also checked in a browser tour (`scripts/i18n-tour.mjs`) for raw keys, leftovers, cut text and the status row at 440 px. Cards already shown are re-translated when the language changes (they stayed in the old language). The native title of the Settings window stays "OpenDive Settings" in every language (a fixed window identifier) |
| Numbers, money, units, dates | In the interface language | OK (unit, 22) | They were written in code ("$0.01", "3.0 %", "500 ms", "1m 05s", dates in the system locale): now `Intl` with the interface language (`src/i18n/format.ts`), Latin digits, left-to-right islands for sizes, step counts, clocks and amounts in Arabic |
| Panel status row | The status always readable | FIXED | The pill was squeezed to a dot when "Step 1 of 50 · $0.0042 · 0:01", Pause and a long Stop shared the row (Russian). The label never shrinks now; the step line drops the time, then the cost, then becomes "1/50" (full line in a tooltip). Checked at 440 px in the 12 languages with the longest statuses |
| Voice commands in 12 languages | stop / pause / resume / yes / no / mute recognised | OK (unit, real recognisers) | Unicode-aware matcher (fillers glued in CJK, folding of spelling variants, `\W` rewritten); 192 real transcripts (whisper-1, gpt-4o-mini-transcribe) of synthetic utterances: 175 recognised, the 17 others are recogniser errors (wrong script or garbled words) |
| Sécurité › Mode par défaut | Panel switches now and at the next start | FIXED | It only applied after a restart; the panel now follows the change live (`controller.ts`) |
| Sécurité › Autonomie (Supervisé / Semi-pilote automatique / Pilote automatique complet) | Replaces « Demander confirmation » (0.6.0); full asks first (warning, « J'ai compris ») | REPLACED | The old select (Avant chaque action / sensibles / Jamais) is gone; a saved value maps to the same level (`settings/parse.ts`, unit-tested). Scenario 17 clicks Supervisé (a plain action asks) and Pilote automatique complet (asks first, then a sensitive action runs without a card) |
| Sécurité › Pilote automatique complet (durée, retour automatique, liste de blocage, questions, réafficher l'avertissement) | Saved and applied | unit (session) | BUILT (0.6.0) | Not clicked in an e2e (values are set through the panel confirmation in 23) |
| Sécurité › Toujours autorisé (Retirer) | The kind asks again | 23 | BUILT (0.6.0) | — |
| Sécurité › sensitive kinds (checkboxes) | Unchecking « Supprimer » stops asking for a delete (semi-autopilot) | OK | Disabled outside semi-autopilot |
| Sécurité › Applications bloquées (add, Retirer) | The action is blocked with a French reason, then allowed again | OK | — |
| Sécurité › Applications autorisées, Politique | — | UNIT | Same code path as the block list |
| Sécurité › Étapes max | The task stops at N steps, explained | OK | — |
| Sécurité › Plafond par session | The task stops with a translated card | FIXED (text) | — |
| Sécurité › Plafond journalier | — | UNIT | Core test |
| Sécurité › Lancer à l'ouverture de session | Autostart entry created, then removed | OK (throw-away HOME) | The autostart crate writes `$HOME/.config/autostart` and ignores `XDG_CONFIG_HOME` |
| Sécurité › Garder au premier plan, Afficher dans le dock | — | OK (Lot F, real switches) | — |
| Sécurité › Mettre en pause quand j'utilise la souris | — | OK on (12); off not clicked | — |
| Sécurité › Autoriser les commandes shell | — | NOT BUILT | No shell tool exists: the switch is disabled, off, with the reason (en + fr). The old confirmation dialog enabled nothing |
| Capture › Format, Largeur maximale | The model receives PNG at 400 px | OK | — |
| Capture › Arbre d'accessibilité | Element list no longer sent; back when on | OK | — |
| Capture › Set-of-marks | Greyed out without the tree | FIXED | It looked active but did nothing without the tree; now disabled with the reason |
| Capture › Mode vidéo dialog: Garder les captures / Je comprends + Passer en vidéo | — | OK | Video mode itself is only partly built (documented) |
| Capture › Stratégie, intervals, seuil, quality, FPS, auto-off | — | UNIT | Policy tests in core. The two sliders have no accessible name (reported) |
| Modèles › Tester ce modèle | « Fonctionne (35 ms) » | OK (probe reached the model; screenshot `04c-model-test.png`) | — |
| Modèles › Ajouter un repli (fallbacks) | A failing primary falls back to the next model, audited | FIXED | The list was saved but **nothing used it** (`withFallback` was never called). It is now wired for orchestrator, fast and vision (`session.ts` `chatModel`) + integration test + scenario 17 |
| Modèles › skill "Fast model" override | — | FIXED (UNIT) | It was read by nothing; now used in "Fast" model speed |
| Modèles › Voix temps réel card | — | V2 | Dead: no realtime engine. Reported to Lot V2 |
| Modèles › presets, Parcourir, temperature, effort, max tokens, speeds | — | UNIT / 11 (Économique preset) | — |
| Fournisseurs › Activer (switch) | Off: the panel asks to connect a model; on: ready again | OK | With its only provider off, Envoyer opens Premiers pas (by design) |
| Fournisseurs › Nom, Tester la connexion, Ajouter (Ollama), Supprimer + Oui, supprimer | Rename kept after restart; « Connecté »; added; removed without touching the other provider and its key | OK | Adding a provider while the current one is off rebinds the roles to the new one (`applyProviderDefaults`, by design) |
| Fournisseurs › key Save / Replace | — | OK (11, 07) | — |
| Instructions › Ajouter l'exemple | Reaches the system prompt; kept after restart | OK | — |
| Skills › Ouvrir le dossier | Opens the folder | FIXED | The capability lacked `opener:allow-open-path`, so it only printed the path. The skills folder is now allowed (`capabilities/default.json`) |
| Skills › Nouvelle compétence, `/` run, Activer, Dupliquer, Supprimer | SKILL.md written, `/bonjour` activates it, disabled skill leaves the `/` menu, copy created, deleted | OK | Built-in skills are English |
| Composer: `/command` fully typed + Entrée | Sends | FIXED | Entrée only re-inserted the command; a second Entrée was needed (seen with the real model run). Now sends (`Composer.tsx`, unit test) |
| Confirmation card: reason line | In the user's language | FIXED | It showed the core's English reason (« declared by the model », seen with the real model); now the kind, translated (`cards.tsx`) |
| Step limit stop | One translated card | FIXED | An extra English assistant message (« I stopped after N steps… ») followed the card; removed (`session.ts`) |
| Skills › Importer (native dialogs) | — | NOT TESTED | — |
| Historique › Charger plus | Older rows load | FIXED (14) | It passed a row id where the native query expects a time, so it loaded nothing (`HistoryPage.tsx`) |
| Historique › Exporter / Importer des réglages | File written through the GTK dialog; import restores | FIXED (permission) | `fs:default` has no write/read-file permission: export silently fell back to a download that does nothing and still said « Réglages exportés ». `fs:allow-write-text-file` and `fs:allow-read-text-file` were added; the paths come from the dialog scope |
| Historique › Effacer, Rétablir les valeurs par défaut | Emptied; defaults restored (panel asks to connect a model) | OK | — |
| À propos › three links | Open in the browser | OK (repo, issues, licence URLs); they now sit in the top card, above the long release notes | — |
| À propos › version block, system information, build line, release notes, « Copier les informations », sidebar footer version | Same version and build line as `opendive --version`; the copied report (11 lines) has version, channel, build date, commit, platform, system, session, WebView, Tauri, language, log file, and no user name; notes of the running version in the interface language | 17 (clipboard read with `xclip`) | see the final run below | New (versioning lot) |
| Restart | Default mode, provider name, instructions kept | OK | — |
| Premiers pas (onboarding) | — | G (11 covers the flow on X11) | — |
| Voix page | — | V2 | — |
| Voix › Isolation de la voix (slider 5 levels, « Tester » live meter, « Pendant une tâche ») | Level saved and applied live to the running capture and to the test (`audio_set_isolation`); meter bars coloured = near voice, grey = noise; « Pendant une tâche » commands / steer | 13 `isolation-ui` (X11), unit `isolation.test.ts` | BUILT (Lot I) | Default `strict` (bench). See PROGRESS « Lot I » for the numbers and what is not achieved |

## GNOME Wayland (headless gnome-shell, Mutter input)

| Run | Result |
|---|---|
| `wayland-e2e.sh controls` (new) | 10/10: mode switcher, question choice, Autoriser, Pause, nothing while paused, Reprendre, Stop, model chip → Settings |
| `wayland-e2e.sh task` | 12/12 |
| `wayland-e2e.sh stop` | 3/3 |

## Reported to other lots (not edited)

- **Lot G** (`windows.rs`): the tray menu labels are English (« Show OpenDive », « Hide », « Pause », « Resume », « Settings… », « Quit OpenDive », Mode › Act/Guide/Ask). The dock right-click actions are English too and exist only for AppImage installs.
- **Lot V2**: the « Voix temps réel » card in Settings › Modèles (model, temperature, effort, tokens) is dead, because there is no realtime engine.
- **Harness, all lots**: the GTK file dialog starts gvfs `wsdd` on the sandbox bus. It outlives the sandbox, keeps `e2e.sh`'s pipe open and holds the shared lock. Scenario 17 now kills it; `scripts/x11-sandbox.sh` should do it for everyone.

## Final run (18 Dec, debug build of that morning)

| Check | Result |
|---|---|
| X11 suite `scripts/e2e.sh` | 15/15 scenarios, 271 assertions, 0 failed |
| Real OpenAI `scripts/e2e-real-features.sh` (gpt-5.4-mini) | 18/18, 15 model calls |
| GNOME Wayland | controls 10/10, task 12/12, stop 3/3 |
