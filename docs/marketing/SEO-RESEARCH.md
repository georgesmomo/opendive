# Search and discovery research for the OpenDive repository

Consulted on **2026-12-18** (all sources below, unless a different date is given). Searches were generic: no personal
data was sent. This file explains the choices made in `README.md`, `README.fr.md` and
[REPO-METADATA.md](REPO-METADATA.md). Re-check it before each release: this product space changes every week.

Evidence levels used below:

- **Measured**: observed directly (HTTP response, API count, autocomplete output), with the command or URL.
- **Documented**: stated by GitHub, OpenAI, Google or another vendor in its own documentation.
- **Reported**: press or third-party articles.
- **Folklore**: common advice with no published evidence. Kept apart, never relied on alone.

## 1. The product space in December 2026

### OpenAI

| Product | What it is (as OpenAI or the press describes it) | Source |
|---|---|---|
| **Skydive** | "A new interface for your computer that turns words into actions." Launched **2026-12-14** in the ChatGPT desktop app for **macOS** ("Windows, soon"). Available to Pro users outside the EEA, the UK and Switzerland, and to Business Premium users globally. Uses "a live video feed of the entire desktop" and receives speech as "a stream of audio tokens", not screenshots. Usage draws from ChatGPT and Codex limits: about 5 h/week (Pro 100), 10 h (Pro 200), 25 h (Pro 500, Default speed), 2.7 h (Pro 500, Fastest); Business Premium 5 h. Safeguards: real-time checks that can block a response or stop an action, a pause of a few seconds before actions such as sending a message or permanently deleting files, take control by moving the mouse, stop button or Escape twice. OpenAI compares its speed with GPT-6.1 Terra in the earlier ChatGPT computer-use feature (17x faster on Default, 26x on Fastest, as reported). | [openai.com/index/meet-skydive](https://openai.com/index/meet-skydive/) (documented); [TechCrunch, 2026-12-14](https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/), [Help Net Security, 2026-12-15](https://www.helpnetsecurity.com/2026/12/15/openai-skydive-chatgpt-feature/) (reported) |
| ChatGPT computer use (desktop app) | Since July 2026 the ChatGPT desktop app can operate local apps and browsers. | [openai.com/index/chatgpt-for-your-most-ambitious-work](https://openai.com/index/chatgpt-for-your-most-ambitious-work), [PCWorld](https://www.pcworld.com/article/3190769/chatgpt-can-now-control-your-whole-desktop-i-tested-it-with-chess.html) (reported) |
| ChatGPT Work | Agent for multi-step office tasks, announced July 2026; Atlas (the browser) was folded into it and discontinued. | [The Next Web](https://thenextweb.com/news/openai-chatgpt-work-agent-launch), [TechRadar](https://techradar.com/pro/openai-shuts-down-its-atlas-browser-after-not-even-a-year) (reported) |
| ChatGPT agent / Operator | Operator (2025) was merged into "ChatGPT agent" in 2025. | [VentureBeat](https://venturebeat.com/ai/openai-unveils-chatgpt-agent-that-gives-chatgpt-its-own-computer-to-autonomously-use-your-email-and-web-apps-download-and-create-files-for-you) (reported) |
| Computer use API | Developer documentation for the computer-use tool. | [developers.openai.com computer use](https://developers.openai.com/ja-JP/docs/computer-use) (documented) |

Naming notes: "Skydive" alone is ambiguous in search (the sport, and an older open-source network analyzer
called Skydive on SourceForge and in Linux Magazine). Always write **"ChatGPT Skydive"** or **"OpenAI Skydive"**.

### Anthropic, Google, Microsoft

| Vendor | Product and status | Source |
|---|---|---|
| Anthropic | **Claude computer use** in Cowork and Claude Code (Claude desktop app), described as a research preview; support pages limit it to some plans and advise against sensitive apps. Cowork launched January 2026, Windows in February 2026. | [claude.com/cowork](https://claude.com/cowork), [Anthropic support](https://support.claude.com/en/articles/14128542), [TechCrunch 2026-01-12](https://www.techcrunch.com/2026/01/12/anthropics-new-cowork-tool-offers-claude-code-without-the-code/) |
| Google | **Gemini 2.5 Computer Use** model (preview, October 2025), built-in computer use in Gemini 3 Pro / 3 Flash previews (January 2026); **Project Mariner** browser agent (research prototype, US, AI Ultra). | [Google blog](https://blog.google/technology/google-deepmind/gemini-computer-use-model/), [Gemini API docs](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-computer-use-preview-10-2025), [Project Mariner](https://deepmind.google/technologies/project-mariner/) |
| Microsoft | **Copilot Actions** on Windows 11 (Windows Insiders, "Agent Workspace"); **Fara-7B**, an open-weight (MIT) 7B computer-use model. | [Windows Insider blog 2025-11-17](https://blogs.windows.com/windows-insider/2025/11/17/copilot-on-windows-copilot-actions-begins-rolling-out-to-windows-insiders/), [Microsoft Research](https://www.microsoft.com/en-us/research/blog/fara-7b-an-efficient-agentic-model-for-computer-use) |

### Open-source projects in the space

General computer-use projects (how they describe themselves; star counts are third-party snapshots, not verified):

| Project | Self-description / scope | Notes |
|---|---|---|
| [trycua/cua](https://github.com/trycua/cua) | "Scale computer-use 2.0 with open-source drivers, cross-OS sandboxes, and benchmarks…" (About text, **measured** from the page title) | Infrastructure and sandboxes for agents, not an end-user desktop assistant. |
| [bytedance/UI-TARS-desktop](https://github.com/bytedance/UI-TARS-desktop) | Multimodal GUI agent desktop app (Mac, Windows) | Tied to the UI-TARS model family. |
| [browser-use/browser-use](https://github.com/browser-use/browser-use) | Python library for agents that control a browser | Browser only. |
| Open Interpreter | Coding agent that runs code on your computer | Code/terminal first. |
| [xlang-ai/OpenCUA](https://github.com/xlang-ai/OpenCUA) | Research models and dataset for computer-use agents | Models, not an app. |
| Agent S (Simular), Bytebot (archived 2026-03-07), Open Computer Use, Fara-7B | Frameworks, models or hosted sandboxes | |

Sources: [GitHub topic computer-use](https://github.com/topics/computer-use), [AI/TLDR UI-TARS page](https://ai-tldr.dev/tools/ui-tars-desktop/), [DEV Community](https://dev.to/serenitiesai/ui-tars-bytedances-open-source-ai-agent-stack-hits-27k-github-stars-410f).

**"Skydive alternative" projects that appeared within days of the launch** (reported by
[essamamdani.com, 2026-12-16/17](https://essamamdani.com/blog/best-open-source-alternatives-openai-skydive-freefall-2026),
[alternativeto.net/software/skydive](https://alternativeto.net/software/skydive), [explainx.ai](https://explainx.ai/blog/opensky-open-source-openai-skydive-alternative-mit-windows-linux-ollama-whisper-github-december-2026)):
Freefall (MIT, macOS first), OpenSky (MIT, macOS/Windows/Linux, Ollama + Whisper offline), Open-Skydive (several
unrelated repositories), DeskDive, LocalDive, NanoSkydive, MiniSkydive, SkydiveKit, SpaceDive, Paraglide (GNOME
Wayland), and two other repositories **also named "opendive"**: `BOT-HARI-01/opendive` (Electron, TypeScript, MIT,
"real-time voice and screen computer-use agent", GNOME Wayland on Ubuntu 24.04) and `zicojiao/opendive` (Swift,
macOS). The roundup ranks "by GitHub traction" (stars).

Consequences for OpenDive:

1. The phrase "open-source Skydive alternative" is already crowded. It is worth using (people search it), but it does
   not differentiate. What does, and is true today: **one app for any LLM with a model per role**, **Tauri + Rust**
   (not Electron), **GNOME Wayland without a permission dialog** through Mutter, **explicit confirmation + takeover +
   step and budget limits**, **skills in the Agent Skills format**, **voice with on-device noise isolation**, and an
   honest status table.
2. **Name collision**: two other GitHub repositories are called `opendive`. GitHub shows `owner/repo` in results, so
   the About text and the first README sentence must carry the distinguishing words (desktop app, any LLM, Tauri,
   Linux, X11 and GNOME Wayland). Consider stating the full name "OpenDive desktop agent" in the About text.
3. Commentary in that roundup notes that Skydive runs on a real-time audio and video model, while the clones drive
   ordinary models through a screenshot loop. OpenDive is in the second group and the README says so.

## 2. What people search (keyword clusters)

### Autocomplete (measured)

Google autocomplete, `suggestqueries.google.com/complete/search?client=firefox&hl=en`, 2026-12-18, script
[`scripts/brand/seo-check.sh`](../../scripts/brand/seo-check.sh) (generic seeds). Selected suggestions, verbatim:

- `chatgpt skydive` → **chatgpt skydive opensource**, chatgpt skydive windows, chatgpt skydive price / cost,
  chatgpt skydive demo / video, chatgpt skydive reddit
- `skydive openai` → skydive openai windows, skydive openai cost, skydive openai price
- `open source skydive` → (only the seed; the rest is about the sport)
- `computer use agent` → computer use agents, **computer use agent github**, **computer use agents open source**,
  computer use agent benchmark, computer use agents claude, computer use agent openai, computer use agent free
- `computer use open source` → computer use open source model, **computer use open source alternative**,
  **claude computer use open source alternative**, codex computer use open source
- `ai that controls my computer` → **ai agent that controls your computer**, ai that controls your computer reddit,
  ai agent that can control my computer, **ai agent that controls your pc**
- `claude computer use` → claude computer use windows, **claude computer use linux**, claude computer use mac,
  claude computer use alternative, claude computer use free alternative
- `chatgpt agent alternative` → chatgpt agent alternative free, **chatgpt agent open source alternative**,
  chatgpt agent mode alternative; `operator alternative open source` → **openai operator open source alternative**
- `ollama computer use` → **ollama computer use agent**, ollama computer use model; `local llm computer use` →
  **best local llm for computer use**
- `gemini computer use` → gemini computer use windows / mac / reddit / vs claude
- `voice control computer ai` → ai voice control computer
- `ai agent linux desktop` → desktop ai agent linux; `wayland ai agent` (seed only); `byok ai agent` (seed only)

Autocomplete shows that a phrase is searched, not how much. No search-volume tool was used.

### Clusters, ranked by fit with what OpenDive really does

| # | Cluster | Example queries | Intent | Fit | Where answered |
|---|---|---|---|---|---|
| 1 | **Open-source alternative to ChatGPT Skydive** | chatgpt skydive opensource, open source skydive, skydive alternative linux / windows | Comparison, find a tool now | High (but crowded, see §1) | Subtitle, comparison table, FAQ |
| 2 | **Computer-use agent, open source** | computer use agent github, computer use agents open source, computer use open source alternative | Discovery of tools | High | H1 sentence, About, topics `computer-use`, `computer-use-agent` |
| 3 | **"AI that controls my computer"** | ai agent that controls your computer / pc, ai that can control my computer | Plain-language discovery | High | First paragraph, "What it can do" |
| 4 | **Any model / bring your own key** | byok ai agent, run with my own API key, OpenAI / Claude / Gemini / OpenRouter | Practical setup | High | "Bring your own model" section, FAQ |
| 5 | **Local / offline** | ollama computer use agent, best local llm for computer use, local llm computer use | Privacy, cost | Medium: supported, but a real local-LLM session is weak today (small models failed action tasks) | Local section, FAQ with honest answer |
| 6 | **Alternatives to other vendors** | claude computer use open source alternative, claude computer use linux, openai operator open source alternative, chatgpt agent open source alternative | Comparison | Medium | FAQ, trademark notice |
| 7 | **Linux and Wayland** | desktop ai agent linux, wayland ai agent, claude computer use linux, skydive linux | Platform gap | High: Linux is the only verified platform, and the vendors ship macOS/Windows first | Platform table, FAQ |
| 8 | **Voice** | ai voice control computer, voice assistant that uses my PC | Hands-free use | Medium (push-to-talk and conversation mode work on a test rig; wake word experimental; no real-time speech model) | Voice section |
| 9 | **Safety** | is it safe to let ai control my computer | Trust | High (confirmations, takeover, limits are built and tested) | Safety section, FAQ |
| 10 | Technology | tauri app, rust, typescript | Developers | Low for users, useful for contributors | Topics, "How it works" |

### Questions to answer in plain sentences (FAQ)

1. Is there an open-source alternative to ChatGPT Skydive? Does Skydive work on Linux or Windows?
2. Can I use my own OpenAI, Anthropic, Gemini or OpenRouter API key? Which models work?
3. Can it run fully locally with Ollama? Which local model should I use?
4. Does it work on Wayland? On Windows or macOS?
5. Is it safe to let an AI agent control my computer? What leaves my machine?
6. Is it as fast as Skydive?
7. How much does it cost?
8. Can I talk to it?
9. How is it different from browser-use, Open Interpreter or cua?
10. Is OpenDive affiliated with OpenAI?

## 3. How repositories are found

### GitHub search (documented)

- Repository search without qualifiers matches the **name, description (About) and topics**; README text is only
  searched with `in:readme`. Source: [Searching for repositories](https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories).
- Results default to **"best match"**, a relevance score; GitHub does not publish its inputs. Stars, forks and
  "recently updated" are documented as **separate sort options**, not as documented ranking factors. Sources:
  [REST search docs](https://docs.github.com/en/rest/search/search), [GitHub blog, Sorting through search results](https://github.blog/news-insights/sorting-through-search-results/).
- **Topics**: at most 20, lowercase letters, numbers and hyphens, 50 characters or less; they power topic pages and
  `topic:` search; featured topics are curated in `github/explore`. Source:
  [Classifying your repository with topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics).
- **README**: looked for in `.github/`, the root, then `docs/`; GitHub generates an outline from headings, gives every
  heading an anchor, truncates beyond 500 KiB, and recommends relative links. Source:
  [About READMEs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes).
- **Social preview**: PNG, JPG or GIF under 1 MB, at least 640×320, **1280×640 recommended**; a solid background is
  safer than transparency. Source:
  [Customizing your repository's social media preview](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview).

### Web search engines (measured on github.com, 2026-12-18)

- The HTML `<title>` of a repository page is **`GitHub - owner/repo: <About description> · GitHub`** and the meta
  description is the About text followed by `owner/repo` (checked with `curl` on `github.com/trycua/cua`). The About
  text is therefore the search-result title and snippet. Keep the important words in its first ~60 characters, since
  result titles are cut around there (folklore on the exact length; the truncation itself is visible in results).
- Links in a rendered README to other sites carry `rel="nofollow"` (checked on `github.com/browser-use/browser-use`):
  README links do not pass ranking to an external site. A project website or docs site gains from links pointing to
  it from elsewhere, not from its own README.
- `github.com/robots.txt` lets AI crawlers (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot,
  PerplexityBot…) fetch repository pages with a crawl delay, and disallows `/*/raw/` and commit lists. Answer engines
  can read the README and the docs pages (`/blob/`), not raw files.
- The `og:image` of a repository is generated by GitHub unless a social preview is uploaded.

### Answer engines (ChatGPT search, Perplexity, Claude, Google AI overviews)

Nothing is documented about how they choose GitHub repositories. What can be done with low risk, and is good for
humans anyway: plain sentences that answer the questions above (they get quoted), a comparison table with sources,
consistent naming, and the same facts in the About text, the README first paragraph and the docs. **Folklore**:
`llms.txt`, "AI SEO" keyword lists, schema markup inside a README (GitHub strips it).

### What drives stars and traffic (reported, not measured here)

Launch posts (Show HN, Reddit communities such as r/LocalLLaMA and r/linux, Product Hunt), being listed in "awesome"
lists and alternative directories (alternativeto.net lists Skydive alternatives), a demo video or GIF at the top of
the README, regular releases (release notes are indexed and show in the sidebar), and replying to issues. Stars feed
GitHub's Trending page and third-party rankings such as the roundup above, which ranks "by GitHub traction".

### Folklore that was not followed

- Repeating keywords in headings, hidden text, long keyword lists at the bottom: no evidence of benefit on GitHub,
  risk of looking spammy to humans and search engines.
- Badges that do not resolve (no release, no npm package, no CI run yet): they look broken. Only badges that work on
  the first day are used.
- Topics chosen for volume rather than relevance (`chatgpt`, `skydive`): misleading, and `skydive` is also an
  unrelated network tool.

## 4. Choices made

- **Primary phrase**: "open-source computer-use agent for the desktop that works with any LLM". Secondary, in plain
  sentences: "AI agent that controls your computer", "open-source alternative to ChatGPT Skydive", "bring your own API
  key", "local models with Ollama or LM Studio", "Linux, X11 and GNOME Wayland", "voice".
- **Title and first sentence** carry the category ("computer-use agent"), the differentiator ("any LLM"), and the
  platform truth ("Linux today"). The Skydive comparison comes second, with a non-affiliation line next to it.
- **About text** and **topics**: see [REPO-METADATA.md](REPO-METADATA.md).
- **Honesty is a ranking asset**: the space is crowded with fresh repositories that claim a lot. A status table that
  says what is verified, experimental or not built is the differentiator readers (and reviewers on HN or Reddit)
  check first.

## 5. Topic pages checked

Public repositories per topic, `api.github.com/search/repositories?q=topic:<t>`, 2026-12-18 (measured; the topic
exists when the count is above zero; "curated" = GitHub has a featured topic page):

| Topic | Repositories | Topic | Repositories | Topic | Repositories |
|---|---:|---|---:|---|---:|
| computer-use | 3,326 | computer-use-agent | 239 | ai-agent | 58,869 |
| ai-agents | 543,394 | desktop-agent | 278 | desktop-automation | 1,907 |
| voice-assistant | 10,242 | voice-agent | 1,980 | ai-assistant | 11,647 |
| llm (curated) | 218,613 | llm-agent | 4,218 | ollama | 41,017 |
| local-llm | 15,082 | openai | 56,449 | anthropic | 33,800 |
| claude | 84,369 | gemini | 40,572 | byok | 2,058 |
| tauri (curated) | 28,314 | tauri-app | 2,007 | tauri-v2 | 830 |
| rust | 189,593 | typescript | 588,132 | linux | 121,317 |
| wayland | 10,526 | x11 | 3,288 | gnome | 5,950 |
| accessibility | 29,090 | gui-automation | 458 | rpa | 2,512 |
| speech-to-text | 18,284 | whisper (curated) | 16,747 | multimodal | 6,497 |
| vision-language-model | 2,722 | agent-skills | 63,866 | mcp | 158,860 |
| self-hosted (curated) | 73,376 | privacy (curated) | 50,598 | open-source-alternative | 159 |
| operator | 1,853 | skydive | 197 | | |

"Curated" = returned by `api.github.com/search/topics?q=<t>+is:curated`; a topic without that mark still has a
page listing its repositories. Small topics (`computer-use-agent`, `desktop-agent`) give a better chance of being
seen near the top of their topic page; large ones (`llm`, `rust`) are about relevance more than visibility. The
`skydive` topic mixes the network analyzer and the new clones: not used. Script:
[`scripts/brand/seo-check.sh`](../../scripts/brand/seo-check.sh).

## 6. What could not be confirmed

- Search **volumes** (no keyword tool was used; autocomplete only shows that a phrase exists).
- The inputs of GitHub's "best match" ranking (unpublished).
- Whether answer engines prefer README text, docs pages or GitHub Pages sites for this kind of query.
- Star counts of competing projects (third-party snapshots disagree).
- The exact model Skydive runs on: OpenAI's page credits the GPT-6 family and compares against GPT-6.1 Terra; some
  articles say it is built on GPT-6.1 Terra.
- Whether Skydive can be limited to some apps (OpenAI's page does not mention app lists).
- Claude computer use plan availability (Anthropic's pages disagree).
