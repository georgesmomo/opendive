# Security Policy

## Supported versions

OpenDive is an early preview. Security fixes go to the `main` branch and to the latest release once releases exist.
Please check that the problem still happens on the latest code before reporting.

| Version | Supported |
|---|---|
| `main` and the latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a security problem.** Report it privately:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** (GitHub private vulnerability reporting). Direct link:
   <https://github.com/georgesmomo/opendive/security/advisories/new>
3. Describe the issue, the affected version (Settings > About > Copy information), the platform and session type
   (X11, GNOME Wayland, macOS, Windows), the provider and model if relevant, and step-by-step reproduction. A proof of
   concept is welcome. Remove API keys and personal data from anything you attach.

We aim to acknowledge reports within 7 days and to agree on a fix and disclosure timeline with the reporter. Credit is
given in the advisory unless you ask otherwise.

## Scope

OpenDive moves the mouse, types on the keyboard and reads the screen of the user's machine, and it sends screen
content and text to the model providers the user configured. The following are explicitly in scope:

- **Prompt-injection bypasses**: text read from the screen, the accessibility tree, a web page or a file that makes
  the agent act against the user's intent, in particular without the confirmation it should have asked for.
- **Confirmation and control bypasses**: any way to perform a sensitive action without the required confirmation at
  the autonomy level in force (supervised or semi-autopilot), including a command line the shell classifier
  (`packages/core/src/safety/shell.ts`) wrongly judges read-only; any way to turn full autopilot on, widen its scope
  or lift its block list without the user's deliberate confirmation (screen content, a skill without the user's
  permission to raise the level, a voice other than the user's); or to get around the app block or allow lists, the
  step limit, the budget caps, Stop, or the pause when the user takes over the mouse. In full autopilot no
  confirmation is asked by design: that alone is not a vulnerability, but screen content steering the agent there is
  a prompt-injection report.
- **Voice**: audio that is not the user's (a TV, a recording, the app's own voice) being accepted as a command that
  approves a confirmation or starts a task.
- **Secret leakage**: exposure of API keys from the OS keychain, the fallback key file, the settings file or an
  exported backup, the log file, the audit log or the history database, or transmission of a key to a provider other
  than the one it belongs to.
- **Data leaving the machine** to anything other than the configured providers, model download hosts and GitHub
  (see [docs/PRIVACY.md](docs/PRIVACY.md)).
- **Skills**: a `SKILL.md` gaining capabilities beyond what its declared models, apps and autonomy allow, or running
  code.
- The Tauri shell, the Rust crates (`od-screen`, `od-input`, `od-a11y`, `od-audio`) and the IPC boundary between the
  webview and the native layer.
- Release artifacts, the npm launcher's download and checksum verification, and signing.

Out of scope: vulnerabilities in third-party model providers themselves, attacks that need physical access to an
unlocked machine where the app is already running, social engineering of maintainers, and the known limits documented
in the README (for example app lists that cannot be enforced on GNOME Wayland).

## Safe harbour

Good-faith research that follows this policy will not be pursued legally. Do not access data that is not yours, and
do not degrade services for other users.
