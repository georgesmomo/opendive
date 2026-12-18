import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anonymizePath,
  fallbackBuildInfo,
  formatBuildLine,
  formatReport,
  getBuildInfo,
  loadBuildInfo,
  setBuildInfoForTests,
  shortDate,
  useBuildInfo,
  type BuildInfo,
  type RuntimeInfo,
} from './build-info';

// vite.config.ts injects the repository's VERSION file (scripts/version.test.mjs checks the manifests against it).
const manifestVersion = __OPENDIVE_VERSION__;

const native = (over: Partial<BuildInfo> = {}): BuildInfo => {
  const info: BuildInfo = {
    name: 'OpenDive',
    version: '0.2.0',
    channel: 'dev',
    profile: 'debug',
    buildDate: '2026-12-18T10:23:45Z',
    commit: 'a1b2c3d4',
    dirty: true,
    os: 'linux',
    arch: 'x86_64',
    target: 'x86_64-unknown-linux-gnu',
    line: '',
    source: 'native',
    ...over,
  };
  info.line = formatBuildLine(info);
  return info;
};

afterEach(() => setBuildInfoForTests(null));

describe('build line', () => {
  // Pinned: the same three strings are asserted by `build_lines` in src-tauri/src/buildinfo.rs.
  it('is formatted exactly like the Rust side', () => {
    expect(formatBuildLine(native())).toBe('OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)');
    expect(formatBuildLine(native({ channel: 'stable', dirty: false, os: 'windows', arch: 'aarch64' }))).toBe(
      'OpenDive 0.2.0 (stable, build 2026-12-18 10:23 UTC, a1b2c3d4, windows aarch64)',
    );
    expect(formatBuildLine(native({ commit: null, dirty: false }))).toBe('OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, no commit, linux x86_64)');
  });

  it('shortens dates', () => {
    expect(shortDate('2026-12-18T10:23:45Z')).toBe('2026-12-18 10:23 UTC');
    expect(shortDate('')).toBe('');
  });
});

describe('web fallback', () => {
  it('carries the version of the VERSION file and a channel, before the app has answered', () => {
    const f = fallbackBuildInfo();
    expect(f.version).toBe(manifestVersion);
    expect(f.source).toBe('web');
    expect(f.line).toBe(`OpenDive ${manifestVersion} (${f.channel}, web preview)`);
    expect(getBuildInfo().version).toBe(manifestVersion);
  });

  it('loadBuildInfo outside the app keeps the fallback and never rejects', async () => {
    await expect(loadBuildInfo()).resolves.toMatchObject({ version: manifestVersion, source: 'web' });
  });
});

describe('useBuildInfo', () => {
  it('first renders the fallback, then follows the app', async () => {
    const { result } = renderHook(() => useBuildInfo());
    expect(result.current.version).toBe(manifestVersion);
    // Let the hook's own load (the web fallback outside the app) settle first: resolving after the
    // native answer below, it overwrote it about one run in two on the CI runners.
    await act(async () => {
      await loadBuildInfo();
    });
    act(() => setBuildInfoForTests(native({ version: manifestVersion })));
    await waitFor(() => expect(result.current.source).toBe('native'));
    expect(result.current.line).toContain('a1b2c3d4+dirty');
  });
});

describe('loadBuildInfo inside the app', () => {
  it('asks the native side once and publishes the answer', async () => {
    vi.resetModules();
    const answer = { ...native(), source: undefined } as Partial<BuildInfo>;
    delete answer.source;
    const appBuildInfo = vi.fn(async () => answer as Omit<BuildInfo, 'source'>);
    vi.doMock('@/app/window-kind', () => ({ isTauri: () => true }));
    vi.doMock('@/platform/tauri/system', () => ({ appBuildInfo }));
    const m = await import('./build-info');
    const info = await m.loadBuildInfo();
    await m.loadBuildInfo();
    expect(appBuildInfo).toHaveBeenCalledTimes(1);
    expect(info.source).toBe('native');
    expect(m.getBuildInfo().line).toBe('OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)');
    vi.doUnmock('@/app/window-kind');
    vi.doUnmock('@/platform/tauri/system');
    vi.resetModules();
  });

  it('falls back quietly when the native call fails', async () => {
    vi.resetModules();
    vi.doMock('@/app/window-kind', () => ({ isTauri: () => true }));
    vi.doMock('@/platform/tauri/system', () => ({
      appBuildInfo: async () => {
        throw new Error('no such command');
      },
    }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const m = await import('./build-info');
    await expect(m.loadBuildInfo()).resolves.toMatchObject({ source: 'web' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    vi.doUnmock('@/app/window-kind');
    vi.doUnmock('@/platform/tauri/system');
    vi.resetModules();
  });
});

describe('bug report text', () => {
  const runtime: RuntimeInfo = { tauriVersion: '2.9.0', webviewVersion: '2.50.1', desktop: 'ubuntu:GNOME', sessionType: 'wayland', displayBackend: 'x11' };

  it('lists the build, the system and the log file, one fact per line', () => {
    const text = formatReport(native(), { system: 'linux 6.8.0', runtime, language: 'fr', logPath: '/home/someone/.local/share/dev.opendive.app/logs/opendive.log' });
    expect(text.split('\n')).toEqual([
      'OpenDive 0.2.0',
      'Version:  0.2.0 (dev)',
      'Build:    2026-12-18 10:23 UTC, debug profile',
      'Commit:   a1b2c3d4 (uncommitted changes)',
      'Platform: linux x86_64 (x86_64-unknown-linux-gnu)',
      'System:   linux 6.8.0',
      'Session:  wayland, desktop ubuntu:GNOME, display x11',
      'WebView:  2.50.1',
      'Tauri:    2.9.0',
      'Language: fr',
      'Log file: ~/.local/share/dev.opendive.app/logs/opendive.log',
    ]);
  });

  it('never carries a user name', () => {
    expect(anonymizePath('/home/alice/.local/share/x.log')).toBe('~/.local/share/x.log');
    expect(anonymizePath('/Users/bob/Library/Logs/x.log')).toBe('~/Library/Logs/x.log');
    expect(anonymizePath('C:\\Users\\carol\\AppData\\Local\\x.log')).toBe('~\\AppData\\Local\\x.log');
    expect(anonymizePath('/var/log/x.log')).toBe('/var/log/x.log');
    expect(formatReport(native(), { logPath: '/home/alice/x.log' })).not.toContain('alice');
  });

  it('says so when there is no commit, and stays short in a plain browser', () => {
    expect(formatReport(native({ commit: null, dirty: false }))).toContain('Commit:   none (built without a git commit)');
    expect(formatReport(fallbackBuildInfo()).split('\n')).toEqual([`OpenDive ${manifestVersion}`, `Version: ${manifestVersion} (${fallbackBuildInfo().channel})`]);
  });
});
