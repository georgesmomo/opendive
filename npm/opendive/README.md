# opendive

**Launcher for OpenDive, the open-source alternative to ChatGPT Skydive: a voice-controlled computer-use agent that works with any LLM (OpenAI, Claude, Gemini, DeepSeek, OpenRouter, Ollama and other local models) on Windows, macOS and Linux.**

This npm package is a tiny launcher. It contains no app code: on first run it downloads the OpenDive desktop app for your system from [GitHub Releases](https://github.com/georgesmomo/opendive/releases), checks its SHA-256 against the release's `SHA256SUMS.txt`, and starts it.

> OpenDive is an early preview and is not affiliated with OpenAI. See the [project README](https://github.com/georgesmomo/opendive#readme) for what works today.
>
> **Not published yet.** No GitHub release and no npm package exist so far: the commands below describe how the launcher will work once the first release is out. It has been tested against a fake local release only (`npm test` in this directory). Until then, build OpenDive from source (see the project README).

## Use

```sh
npx opendive            # download (first time), verify, start
npm install -g opendive # or install the `opendive` command
opendive --help
```

Requires Node.js 18 or newer. **No dependencies, and nothing is downloaded at install time**: the download happens on the first run.

| Command | Does |
|---------|------|
| `opendive [args...]` | Install the app if needed, then start it detached from the terminal, passing `args` to it |
| `opendive --version` | Launcher version, and whether the app is installed |
| `opendive --update` | Install the latest release and exit |
| `opendive --path` | Print the path of the installed app |
| `opendive --install-only` | Download and verify without starting |
| `opendive --uninstall-cache` | Delete the downloaded app (your settings and data are untouched) |
| `opendive --help` | Show help |
| `opendive -- <args>` | Pass arguments to the app even if they look like launcher flags |

Launcher flags are only recognised as the first argument.

The package version equals the app version it installs: `npx opendive@latest` runs the newest release, `npx opendive@0.1.0` runs 0.1.0.

## Which build does it download?

| System | File from the release |
|--------|-----------------------|
| Linux x64 | `.AppImage` (run directly; falls back to extract-and-run when FUSE is missing) |
| macOS arm64 / x64 | `.app.tar.gz` when the release has one, otherwise the `.dmg` (unpacked into the cache) |
| Windows x64 | a portable `.exe` if present, otherwise the `-setup.exe`, installed silently into the cache folder |

The macOS and Windows paths are untested so far. Other systems get a clear message and a pointer to building from source.

## Safety

- Every download is checked against the SHA-256 listed in `SHA256SUMS.txt` of the same release. On a mismatch the file is deleted, nothing is run and the exit code is 4. A missing checksum file is an error, never a shortcut.
- Files are downloaded only from `https://github.com/georgesmomo/opendive/releases` unless you set `OPENDIVE_DOWNLOAD_BASE` yourself.
- The launcher sends no telemetry.

## Configuration

| Variable | Meaning |
|----------|---------|
| `OPENDIVE_VERSION` | Install this version instead of the launcher's own (`latest` allowed) |
| `OPENDIVE_DOWNLOAD_BASE` | Fetch `SHA256SUMS.txt` and the app from this URL (a mirror); `{version}` is replaced |
| `OPENDIVE_CACHE_DIR` | Where downloads live. Default: `~/.cache/opendive` (Linux), `~/Library/Caches/opendive` (macOS), `%LOCALAPPDATA%\opendive\Cache` (Windows) |
| `OPENDIVE_API_BASE` | GitHub API base used to look up the latest release (`--update`) |
| `GITHUB_TOKEN` | Optional; raises the GitHub API rate limit for `--update` |

Exit codes: `0` ok, `1` error, `2` unsupported platform, `3` network (offline, rate limit, not found), `4` checksum mismatch.

## Troubleshooting

- **"Cannot reach github.com"**: you are offline or behind a proxy Node does not use. Download the installer from the Releases page instead.
- **"rate limit"**: wait, or set `GITHUB_TOKEN`.
- **"Not found ... draft"**: the release is not public yet.
- **AppImage will not start**: install FUSE 2 (`libfuse2`), or it will be run with `APPIMAGE_EXTRACT_AND_RUN=1` automatically when `/dev/fuse` is missing.
- Start over: `opendive --uninstall-cache`.

## License

MIT. Source: <https://github.com/georgesmomo/opendive> (directory `npm/opendive`).
