# Repository metadata (proposal, not applied)

Everything here is set by hand in the GitHub web interface (or with `gh repo edit` by the maintainer). Why each
choice: [SEO-RESEARCH.md](SEO-RESEARCH.md). Checked on 2026-12-18.

## About description

GitHub uses this text as the page title and the meta description of the repository
(`GitHub - georgesmomo/opendive: <About> · GitHub`), so it is the search-result title and snippet. The important words
come first.

**Recommended (302 characters, limit 350):**

```text
Open-source computer-use agent for your desktop that works with any LLM. Speak or type: it sees your screen and uses the mouse and keyboard. Bring your own key (OpenAI, Claude, Gemini, OpenRouter) or run local models (Ollama, LM Studio). An alternative to ChatGPT Skydive. Linux: X11 and GNOME Wayland.
```

**Short variant (129 characters)**, for directories, social bios and the npm package description:

```text
Open-source computer-use agent for any LLM: voice, screen, mouse and keyboard. Your own key or local models. Linux X11 + Wayland.
```

Notes:

- Two other repositories are also called `opendive` (`BOT-HARI-01/opendive`, Electron; `zicojiao/opendive`, Swift, macOS).
  The words "any LLM", "Linux", "X11 and GNOME Wayland" and the bring-your-own-key list are what tell this one apart in
  results.
- Update "Linux: X11 and GNOME Wayland" when Windows or macOS are validated; never list a platform that has not run.
- The root `package.json` description ("OpenDive: open-source voice + screen computer-use agent for any LLM") is
  consistent with it.

## Topics (20, all existing topics)

```text
computer-use computer-use-agent ai-agent desktop-agent desktop-automation voice-assistant llm llm-agent ollama local-llm openai claude gemini byok tauri rust linux wayland accessibility agent-skills
```

| Topic | Repositories (2026-12-18) | Why |
|---|---:|---|
| computer-use | 3,326 | The category name used by OpenAI, Anthropic and Google |
| computer-use-agent | 239 | Same, small topic: good visibility |
| ai-agent | 58,869 | Broad category |
| desktop-agent | 278 | What it is, small topic |
| desktop-automation | 1,907 | What it does |
| voice-assistant | 10,242 | Voice input and spoken answers |
| llm | 218,613 | Curated topic |
| llm-agent | 4,218 | Category |
| ollama | 41,017 | Local models, a searched combination ("ollama computer use agent") |
| local-llm | 15,082 | Same |
| openai | 56,449 | Supported and tested provider |
| claude | 84,369 | Supported provider (preset; not yet tested with a real key) |
| gemini | 40,572 | Supported provider (preset; not yet tested with a real key) |
| byok | 2,058 | Bring your own key |
| tauri | 28,314 | Curated topic, the app framework |
| rust | 189,593 | Native layer |
| linux | 121,317 | The verified platform |
| wayland | 10,526 | GNOME Wayland support is a differentiator |
| accessibility | 29,090 | Uses the accessibility tree (AT-SPI) to read and act |
| agent-skills | 63,866 | Skills in the Agent Skills format |

Left out on purpose: `skydive` (shared with an unrelated network analyzer, and a trademark), `chatgpt`, `anthropic`
(one vendor topic per provider family is enough), `typescript` (the language bar shows it), `windows`, `macos` (not
validated), `mcp` (not built).

## Website

- **Now**: leave the homepage field empty. A link back to the repository adds nothing.
- **Later**: a small GitHub Pages site (for example `https://georgesmomo.github.io/opendive/`) with the demo video,
  install instructions and the FAQ. It is a separate page that search engines and answer engines can index and link
  to, and links from it are not `nofollow`. Set it as the homepage once it exists.

## Repository settings to switch on before announcing

- **Social preview**: upload `assets/brand/social-preview.png` (1280×640, about 160 KB) in Settings → General → Social
  preview. Regenerate with `python3 scripts/brand/make-social-preview.py`.
- **Discussions**: on (the issue chooser in `.github/ISSUE_TEMPLATE/config.yml` and `SUPPORT.md` link to it).
- **Private vulnerability reporting**: on (Settings → Code security). `SECURITY.md` relies on it.
- **Dependabot alerts and security updates**: on.
- **Branch protection on `main`**: require the `CI` workflow's jobs once they have passed once.
- Labels used by the issue forms: `bug`, `enhancement`, `needs-triage`, `test-report` (GitHub creates the first two
  by default; create the other two, otherwise the forms still work but those labels are not applied).
- Releases: keep the "Releases" section visible in the sidebar; mark the first ones as **pre-release**.

## First release notes (draft)

Title: `OpenDive vX.Y.Z (preview)`, replace `X.Y.Z` with the content of `VERSION` at tag time, and copy the
`CHANGELOG.md` section of that version under "What changed". Mark it as a pre-release.

```markdown
OpenDive is an open-source computer-use agent for the desktop: speak or type a request, it looks at the screen and
uses the mouse and keyboard to do it, with the LLM you choose (your own API key, or a local model with Ollama or
LM Studio). This is the first public preview.

**Platforms.** Linux only for now: X11, and GNOME on Wayland with limits (primary monitor, see docs/WAYLAND.md).
Windows and macOS builds are experimental: tested on CI virtual machines only, never on a real PC or Mac, and
unsigned. Help testing is welcome (docs/PORTING.md).

**Downloads.** The `.deb` package (Debian, Ubuntu) and the `.AppImage` (other x86-64 distributions), amd64 only. Check them against `SHA256SUMS.txt`. The packages are not signed.

**What works.** Act, Guide and Ask modes; clicking, typing, keys, scrolling and apps; reading whole pages on Linux;
confirmation before sensitive actions; Stop, takeover with the mouse, step limit and budget caps; a model per role
from any provider; voice (tap to talk, push-to-talk, conversation mode with on-device voice isolation); skills.

**Tested with** the real OpenAI API (`gpt-5.4-mini`, `gpt-6.1-terra`) and a scripted model, in headless X11 and
GNOME Wayland sessions. Other cloud providers have presets but were not tried with a real key yet; a small local
model did not complete action tasks. The wake phrase is experimental; there is no real-time speech-to-speech model.

**Privacy.** No telemetry. Screen content goes only to the providers you configure.

Not affiliated with OpenAI. Full list of changes below.

## What changed
(paste the CHANGELOG.md section of this version)
```
