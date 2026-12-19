# Contributing to OpenDive

Thanks for your interest in OpenDive. This guide explains how to set up the project, where code lives, how it is
tested, and what we expect from a pull request. By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

The most useful contributions right now: **testing on Windows and macOS** (so far run on CI virtual machines only, see
[docs/PORTING.md](docs/PORTING.md)), **trying cloud providers and local models** that have not been verified with a
real key, translations, and skills. A test report is a contribution: use the "Platform or provider test report" issue
form.

## Prerequisites

- **Node.js 22 or newer** and npm
- **Rust stable 1.94 or newer** (install with [rustup](https://rustup.rs))
- **Linux system packages** required by Tauri and the native crates (WebKitGTK 4.1, GTK 3, AT-SPI, ALSA/PipeWire, X11
  and Wayland libraries, and the test tools Xvfb, openbox, xdotool). The list and a **no-sudo** setup are in
  [scripts/README.md](scripts/README.md).
- Run `source scripts/dev-env.sh` in each shell that builds Rust: it puts `~/.cargo/bin` on `PATH`, sets
  `CARGO_TARGET_DIR=~/.cache/opendive/target`, and wires the no-sudo sysroot when it exists.

## Repository layout

| Layer | Path | Language |
|-------|------|----------|
| Desktop UI (panel, overlay, settings) | `apps/desktop/src` | TypeScript / React |
| Platform implementation (Tauri invoke/events) | `apps/desktop/src/platform` | TypeScript |
| Agent core: agent loop, provider router, skills, voice logic | `packages/core` | TypeScript |
| Tauri shell: commands, windows, tray, keychain, SQLite, log file | `apps/desktop/src-tauri` | Rust |
| Screen capture and frame diff | `crates/od-screen` | Rust |
| Mouse/keyboard injection, windows, apps, takeover | `crates/od-input` | Rust |
| Accessibility tree and page text | `crates/od-a11y` | Rust |
| Microphone, playback, voice detection and isolation, local STT/TTS | `crates/od-audio` | Rust |
| Built-in skills | `skills/` | Markdown |
| npm launcher | `npm/opendive` | JavaScript |
| End-to-end scenarios and harness | `e2e/` | Shell, TypeScript, Python |

The agent core depends only on the `Platform` interface, so it is tested in Node with a fake platform. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## Build and run

```sh
npm ci                                                            # JavaScript dependencies
source scripts/dev-env.sh
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # debug binary with the UI embedded
scripts/run-debug.sh                                              # start it on your desktop (log: ~/opendive.log)
npm run dev                                                       # or: hot-reload development build
scripts/bundle.sh                                                 # release build + .deb + AppImage (slow, needs RAM)
```

## Tests

Fast checks, run them before every pull request:

```sh
npm run typecheck                 # all TypeScript packages
npm run lint                      # ESLint
npm test                          # unit and integration tests (core, desktop UI, scripts)
cargo fmt --all --check           # Rust formatting
cargo test --workspace            # Rust unit tests
```

The same checks run in GitHub Actions on every push and pull request ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

### End-to-end tests (real app, sandboxed)

These drive the built app like a user (real mouse and keyboard events, buttons found by their accessible name) in a
**private headless session**, so they never touch your desktop. The model is a scripted mock OpenAI-compatible
server. Build the debug binary first, then:

```sh
scripts/e2e.sh                    # every scenario in e2e/scenarios/, each in its own headless X11 sandbox
scripts/e2e.sh 01 03              # only the scenarios whose name contains 01 or 03
scripts/wayland-e2e.sh task       # real app in a private headless GNOME Shell (task, stop, controls, journey, settings…)
scripts/selftest.sh               # native bridge self-test and command-line flags
```

Artifacts land in `e2e/out/<scenario>/` (git-ignored): screenshots, `app.log`, `chat.jsonl` (what the model
received), `audit.txt` (what the app did), `assertions.txt`. Look at the screenshots: a passing assertion is not
proof that the screen looks right. Only one sandbox should run at a time on a machine. Details:
[e2e/README.md](e2e/README.md).

Changes to native code, the agent loop or the panel should keep these green; add a scenario in `e2e/scenarios/`
for new user-visible behaviour.

**Real-provider scenarios** (`scripts/e2e-real-features.sh`, `scripts/e2e-voice-openai.sh`,
`scripts/e2e-voice-real.sh`) read `OPENAI_API_KEY` from the environment and send it only to a local relay process;
the app under test only ever has a placeholder key. They cost a little money and are never run in CI. Never write a
key into a file, a fixture, a log or a commit.

## Shared contracts

`packages/core/src/contracts/` is the interface between modules. Changes there affect every module, so **open a
discussion or issue before changing a contract**. Additive, optional changes are the norm; breaking changes need
explicit agreement from the maintainers.

## Adding a provider preset

Follow [docs/PROVIDERS.md](docs/PROVIDERS.md#adding-a-provider-preset-in-code):

1. Add the kind and the preset (`packages/core/src/llm/presets.ts`); use the OpenAI-compatible adapter when the
   provider exposes that API.
2. Add tests for model discovery and the connection test against a fake HTTP endpoint.
3. Say in the pull request whether you tried it with a real key, and with which models.

## Contributing a skill

A skill is a folder containing a `SKILL.md` file (YAML front matter followed by Markdown instructions):

```
skills/<skill-id>/
  SKILL.md
```

- The folder name is the skill id: lowercase letters, digits and hyphens. It is also its `/command`.
- The front matter must include `name` and `description`. The description is used to suggest the skill, so make it
  specific.
- Skills must not contain executable scripts.
- Declare only the models, apps and autonomy level the skill really needs.

Field reference: [skills/README.md](skills/README.md); guide: [docs/SKILLS.md](docs/SKILLS.md).

## Adding a translation

The UI ships in English (default and fallback) and French. A language is one entry in
`packages/core/src/i18n/languages.json` plus a folder `apps/desktop/src/locales/<code>/` (copy of `en/`, same keys,
values translated); no code change. The full guide, plural rules, terms and the completeness test:
[docs/TRANSLATING.md](docs/TRANSLATING.md). Every new user-facing string needs at least `en` and `fr`.

## Changelog

User-visible changes get one bullet under `[Unreleased]` in both `CHANGELOG.md` and `CHANGELOG.fr.md`, written for
the user. Versions are managed with `scripts/version.sh` (see [docs/RELEASING.md](docs/RELEASING.md)); do not edit
version numbers by hand.

## Commit style

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(core): add Mistral provider preset
fix(input): release modifier keys when a session is stopped
docs: clarify Wayland limitations
test(e2e): cover the new conversation button on GNOME
```

Use a scope that matches the layer (`core`, `desktop`, `tauri`, `screen`, `input`, `a11y`, `audio`, `voice`, `skills`,
`e2e`, `ci`, `docs`). Keep the subject under 72 characters and use the body to explain why the change is needed.

## Pull request checklist

- [ ] The change is focused; unrelated changes are in separate pull requests.
- [ ] `npm run typecheck`, `npm run lint`, `npm test` pass; for Rust changes `cargo fmt --all --check` and `cargo test --workspace` too.
- [ ] Relevant end-to-end scenarios pass for UI, agent or native changes.
- [ ] New behaviour has tests, or the pull request explains why it cannot have them.
- [ ] Contracts in `packages/core/src/contracts/` are unchanged, or the change was discussed first.
- [ ] Strings shown to users go through the locale files, in English and French.
- [ ] No secrets, API keys or personal screen captures in code, tests, fixtures or logs.
- [ ] Documentation and the changelog are updated when behaviour or setup changes.
- [ ] Commits follow Conventional Commits.

The pull request template repeats this list.
