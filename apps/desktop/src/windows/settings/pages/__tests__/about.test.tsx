import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { formatBuildLine, setBuildInfoForTests, type BuildInfo } from '@/lib/build-info';
import { AboutPage } from '../AboutPage';
import { setup } from './helpers';

const VERSION = __OPENDIVE_VERSION__;

const nativeBuild = (over: Partial<BuildInfo> = {}): BuildInfo => {
  const info: BuildInfo = {
    name: 'OpenDive',
    version: VERSION,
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

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => setBuildInfoForTests(null));

describe('About page: version block', () => {
  it('shows the version of the VERSION file, the channel and the build line', async () => {
    const h = setup();
    act(() => setBuildInfoForTests(nativeBuild()));
    h.show(<AboutPage />);
    expect(screen.getByTestId('app-version')).toHaveTextContent(VERSION);
    expect(screen.getByTestId('about-version-chip')).toHaveTextContent(`v${VERSION}`);
    expect(screen.getByTestId('about-channel')).toHaveTextContent('Development (debug build)');
    expect(screen.getByTestId('about-build-date')).toHaveTextContent('2026-12-18 10:23 UTC');
    expect(screen.getByTestId('about-commit')).toHaveTextContent('a1b2c3d4+dirty');
    expect(screen.getByTestId('build-line')).toHaveValue(`OpenDive ${VERSION} (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)`);
    expect(screen.getByRole('textbox', { name: 'Build line' })).toBe(screen.getByTestId('build-line'));
    await waitFor(() => expect(screen.getByTestId('about-system')).toHaveTextContent('linux fake'));
  });

  it('says plainly when there is no commit, and shows Stable for a release', async () => {
    const h = setup();
    act(() => setBuildInfoForTests(nativeBuild({ channel: 'stable', profile: 'release', commit: null, dirty: false })));
    h.show(<AboutPage />);
    expect(screen.getByTestId('about-channel')).toHaveTextContent('Stable');
    expect(screen.getByTestId('about-commit')).toHaveTextContent('–');
    expect(screen.getByText('Built without a git commit.')).toBeInTheDocument();
  });

  it('is in French', async () => {
    await i18n.changeLanguage('fr');
    const h = setup();
    act(() => setBuildInfoForTests(nativeBuild()));
    h.show(<AboutPage />);
    expect(screen.getByText('Date de build')).toBeInTheDocument();
    expect(screen.getByText('Développement (build de débogage)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copier les informations' })).toBeInTheDocument();
    expect(screen.getByText(`Nouveautés de la version ${VERSION}`)).toBeInTheDocument();
    await i18n.changeLanguage('en');
  });
});

describe('About page: Copy information', () => {
  it('puts a clean multi-line report in the clipboard and says so', async () => {
    const h = setup();
    act(() => setBuildInfoForTests(nativeBuild()));
    h.show(<AboutPage />);
    await waitFor(() => expect(screen.getByTestId('about-system')).toHaveTextContent('linux fake'));
    await h.user.click(screen.getByRole('button', { name: 'Copy information' }));
    await waitFor(() => expect(screen.getByTestId('copy-info')).toHaveTextContent('Copied'));
    const text = h.platform.desktop.clipboard;
    expect(text.split('\n')).toEqual([
      `OpenDive ${VERSION}`,
      `Version:  ${VERSION} (dev)`,
      'Build:    2026-12-18 10:23 UTC, debug profile',
      'Commit:   a1b2c3d4 (uncommitted changes)',
      'Platform: linux x86_64 (x86_64-unknown-linux-gnu)',
      'System:   linux fake',
      'Language: en',
      'Autonomy: semi',
    ]);
  });
});

describe('About page: what is new', () => {
  it('lists the release notes of the running version, grouped, in English', () => {
    const h = setup();
    h.show(<AboutPage />);
    const notes = screen.getByTestId('release-notes');
    expect(screen.getByText(`What’s new in ${VERSION}`)).toBeInTheDocument();
    // A release has at least one group, not necessarily all three (a feature release may fix nothing,
    // a patch may add nothing): the headings present must be the translated group names.
    const headings = within(notes).getAllByRole('heading').map((h) => h.textContent);
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) expect(['Added', 'Changed', 'Fixed', 'Deprecated', 'Removed', 'Security']).toContain(h);
    // At least one entry: a small release (a patch) may list only a few.
    expect(within(notes).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('and in French', async () => {
    await i18n.changeLanguage('fr');
    const h = setup();
    h.show(<AboutPage />);
    const notes = screen.getByTestId('release-notes');
    const headings = within(notes).getAllByRole('heading').map((h) => h.textContent);
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) expect(['Ajouté', 'Modifié', 'Corrigé', 'Obsolète', 'Supprimé', 'Sécurité']).toContain(h);
    await i18n.changeLanguage('en');
  });

  it('opening the page counts as having seen this version', async () => {
    const h = setup({ settings: () => ({ onboardingDone: true, lastSeenVersion: '0.1.0' }) });
    await h.store.getState().reload();
    h.show(<AboutPage />);
    await waitFor(() => expect(h.settings().lastSeenVersion).toBe(VERSION));
  });
});
