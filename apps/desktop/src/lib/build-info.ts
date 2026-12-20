/**
 * What this build is: version, channel, build date, commit, platform. One typed module for every place
 * that shows it (panel label, Settings > About, sidebar, onboarding, bug report).
 *
 * The facts come from the Rust side (`app_build_info`, src-tauri/src/buildinfo.rs), the only place that
 * knows the build date and the commit. Until they arrive, and in a plain browser or in tests, the
 * version and channel injected at build time by vite.config.ts are used, so the version is never missing
 * from the first paint. `formatBuildLine` is the same string as `buildinfo::build_line` in Rust
 * (each side pins it with a test).
 */
import { useEffect, useState } from 'react';
import { isTauri } from '@/app/window-kind';

export interface BuildInfo {
  name: string;
  version: string;
  /** `dev`, `stable`, or the `OPENDIVE_CHANNEL` given at build time. */
  channel: string;
  /** `debug` | `release`. */
  profile: string;
  /** UTC `YYYY-MM-DDTHH:MM:SSZ`, empty when unknown (web preview). */
  buildDate: string;
  /** Short git hash; null without a git checkout or before the first commit. */
  commit: string | null;
  dirty: boolean;
  os: string;
  arch: string;
  target: string;
  /** The one-line description, e.g. `OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)`. */
  line: string;
  /** Where these facts come from: the app itself, or the web fallback (browser, tests, before the app answers). */
  source: 'native' | 'web';
}

export interface RuntimeInfo {
  tauriVersion: string;
  webviewVersion: string | null;
  desktop: string | null;
  sessionType: string | null;
  displayBackend: string | null;
}

export const PRODUCT_NAME = 'OpenDive';

/** `2026-12-18T10:23:45Z` -> `2026-12-18 10:23 UTC`; anything shorter comes back unchanged. */
export function shortDate(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : iso;
}

export function formatCommit(info: Pick<BuildInfo, 'commit' | 'dirty'>): string {
  if (!info.commit) return 'no commit';
  return info.dirty ? `${info.commit}+dirty` : info.commit;
}

/** `OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)`. */
export function formatBuildLine(info: BuildInfo): string {
  if (info.source === 'web') return `${info.name} ${info.version} (${info.channel}, web preview)`;
  return `${info.name} ${info.version} (${info.channel}, build ${shortDate(info.buildDate)}, ${formatCommit(info)}, ${info.os} ${info.arch})`;
}

/** What the web bundle knows by itself. */
export function fallbackBuildInfo(): BuildInfo {
  const info: BuildInfo = {
    name: PRODUCT_NAME,
    version: __OPENDIVE_VERSION__,
    channel: __OPENDIVE_CHANNEL__,
    profile: __OPENDIVE_CHANNEL__ === 'dev' ? 'debug' : 'release',
    buildDate: '',
    commit: null,
    dirty: false,
    os: 'web',
    arch: '',
    target: '',
    line: '',
    source: 'web',
  };
  info.line = formatBuildLine(info);
  return info;
}

// ───────────────────────────── loading ─────────────────────────────

let current: BuildInfo = fallbackBuildInfo();
let loading: Promise<BuildInfo> | null = null;
const listeners = new Set<(i: BuildInfo) => void>();

function publish(info: BuildInfo) {
  current = info;
  for (const l of listeners) l(info);
}

/** Ask the app once (cached). Never rejects: a failure keeps the web fallback. */
export function loadBuildInfo(): Promise<BuildInfo> {
  if (loading) return loading;
  loading = (async () => {
    if (!isTauri()) return current;
    try {
      const { appBuildInfo } = await import('@/platform/tauri/system');
      const native = await appBuildInfo();
      const info: BuildInfo = { ...native, source: 'native' };
      publish(info);
      return info;
    } catch (e) {
      console.warn('[build-info] app_build_info failed, using the web fallback', e);
      return current;
    }
  })();
  return loading;
}

/** The build, synchronously (the web fallback until `loadBuildInfo` resolved). */
export function getBuildInfo(): BuildInfo {
  return current;
}

/** React hook: the web fallback at first paint, the app's own answer a few milliseconds later. */
export function useBuildInfo(): BuildInfo {
  const [info, setInfo] = useState<BuildInfo>(current);
  useEffect(() => {
    listeners.add(setInfo);
    void loadBuildInfo().then(setInfo);
    return () => {
      listeners.delete(setInfo);
    };
  }, []);
  return info;
}

/** Runtime facts (WebKit, desktop session…), fetched when the About page opens. Null outside the app. */
export async function loadRuntimeInfo(): Promise<RuntimeInfo | null> {
  if (!isTauri()) return null;
  try {
    const { appRuntimeInfo } = await import('@/platform/tauri/system');
    return await appRuntimeInfo();
  } catch {
    return null;
  }
}

/** Tests only: pin the build the UI sees (null = back to the web fallback). */
export function setBuildInfoForTests(info: BuildInfo | null): void {
  loading = info ? Promise.resolve(info) : null;
  publish(info ?? fallbackBuildInfo());
}

// ───────────────────────────── support report ─────────────────────────────

/** Home directories are replaced by `~`: a report is pasted in public issues. */
export function anonymizePath(p: string): string {
  return p.replace(/^\/(?:home|Users)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export interface ReportExtras {
  /** `system_os`: platform and kernel / OS version. */
  system?: string | null;
  runtime?: RuntimeInfo | null;
  /** Interface language in use (`en`, `fr`). */
  language?: string | null;
  logPath?: string | null;
  /** Autonomy level in force (`supervised`, `semi`, `full`, with its scope). */
  autonomy?: string | null;
}

/**
 * The text of "Copy information": plain lines, English whatever the interface language (the maintainers
 * read it), no user name, no key, no conversation.
 */
export function formatReport(info: BuildInfo, x: ReportExtras = {}): string {
  const rows: Array<[string, string]> = [['Version', `${info.version} (${info.channel})`]];
  if (info.source === 'native') {
    rows.push(['Build', `${shortDate(info.buildDate)}, ${info.profile} profile`]);
    rows.push(['Commit', info.commit ? (info.dirty ? `${info.commit} (uncommitted changes)` : info.commit) : 'none (built without a git commit)']);
    rows.push(['Platform', `${info.os} ${info.arch}${info.target ? ` (${info.target})` : ''}`]);
  }
  if (x.system) rows.push(['System', x.system]);
  const r = x.runtime;
  if (r) {
    const session = [r.sessionType, r.desktop ? `desktop ${r.desktop}` : null, r.displayBackend ? `display ${r.displayBackend}` : null].filter(Boolean).join(', ');
    if (session) rows.push(['Session', session]);
    rows.push(['WebView', r.webviewVersion ?? 'unknown']);
    rows.push(['Tauri', r.tauriVersion]);
  }
  if (x.language) rows.push(['Language', x.language]);
  if (x.autonomy) rows.push(['Autonomy', x.autonomy]);
  if (x.logPath) rows.push(['Log file', anonymizePath(x.logPath)]);
  const width = Math.max(...rows.map(([k]) => k.length));
  return [`${info.name} ${info.version}`, ...rows.map(([k, v]) => `${`${k}:`.padEnd(width + 2)}${v}`)].join('\n');
}
