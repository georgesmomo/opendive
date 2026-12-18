import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@/i18n';
import i18n from '@/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { formatBuildLine, setBuildInfoForTests, type BuildInfo } from '@/lib/build-info';
import { setSettingsStoreForTests } from '@/settings/store';
import { createFakeRuntime, createFakeShell, createTestSettings } from '@/test/fakes';
import { PanelContext } from './context';
import { createPanelController } from './controller';
import { PanelView } from './PanelView';

const VERSION = __OPENDIVE_VERSION__;

const nativeBuild = (over: Partial<BuildInfo> = {}): BuildInfo => {
  const info: BuildInfo = {
    name: 'OpenDive',
    version: VERSION,
    channel: 'dev',
    profile: 'debug',
    buildDate: '2026-12-18T10:23:45Z',
    commit: null,
    dirty: false,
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

async function mount(opts: { expanded?: boolean; settings?: Parameters<typeof createTestSettings>[0]; load?: boolean } = {}) {
  await i18n.changeLanguage('en');
  const fr = createFakeRuntime({});
  const shell = createFakeShell();
  const settings = createTestSettings(opts.settings ?? {});
  if (opts.load) await settings.getState().reload();
  setSettingsStoreForTests(settings);
  const controller = createPanelController({ runtime: fr.runtime, settings, shell });
  controller.setExpanded(opts.expanded ?? true);
  await controller.start();
  render(
    <TooltipProvider>
      <PanelContext.Provider value={controller}>
        <PanelView shell={shell} />
      </PanelContext.Provider>
    </TooltipProvider>,
  );
  return { shell, settings, controller };
}

beforeEach(() => setSettingsStoreForTests(null));
afterEach(() => setBuildInfoForTests(null));

describe('version label in the header', () => {
  it('shows the running version, in the expanded panel and in the collapsed bar', async () => {
    for (const expanded of [true, false]) {
      const { controller } = await mount({ expanded });
      const label = screen.getByTestId('version-label');
      expect(label).toHaveTextContent(`v${VERSION}`);
      expect(controller.store.getState().expanded).toBe(expanded);
      document.body.innerHTML = '';
    }
  });

  it('is a button named after the version that opens Settings > About', async () => {
    const { shell } = await mount();
    const button = screen.getByRole('button', { name: `OpenDive version ${VERSION}. Open About` });
    await userEvent.click(button);
    expect(shell.calls).toContain('settings:about');
  });

  it('carries a dev badge on a development build and none on a stable one', async () => {
    await mount();
    expect(screen.getByTestId('version-label')).toHaveTextContent(`v${VERSION}dev`);
    act(() => setBuildInfoForTests(nativeBuild({ channel: 'stable' })));
    await waitFor(() => expect(screen.getByTestId('version-label')).toHaveTextContent(`v${VERSION}`));
    expect(screen.getByTestId('version-label').querySelector('[data-testid="channel-badge"]')).toBeNull();
  });

  it('gives the full build line in its tooltip', async () => {
    await mount();
    act(() => setBuildInfoForTests(nativeBuild({ commit: 'a1b2c3d4', dirty: true })));
    await userEvent.hover(screen.getByTestId('version-label'));
    const tip = (await screen.findAllByText(/build 2026-12-18 10:23 UTC, a1b2c3d4\+dirty, linux x86_64/))[0]!;
    expect(tip).toHaveTextContent(`OpenDive ${VERSION} (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)`);
  });

  it('is read in French too', async () => {
    await mount();
    await act(async () => i18n.changeLanguage('fr'));
    expect(screen.getByRole('button', { name: `Version ${VERSION} d’OpenDive. Ouvrir À propos` })).toBeInTheDocument();
    await act(async () => i18n.changeLanguage('en'));
  });
});

describe('"OpenDive was updated" strip', () => {
  it('appears once for a profile that last saw an older version, and goes away for good when closed', async () => {
    const { settings } = await mount({ load: true, settings: { onboardingDone: true, lastSeenVersion: '0.1.0' } });
    const strip = await screen.findByTestId('update-notice');
    expect(strip).toHaveTextContent(`OpenDive was updated to ${VERSION}.`);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('update-notice')).toBeNull();
    expect(settings.getState().settings.lastSeenVersion).toBe(VERSION);
  });

  it('its link opens About and counts as seen', async () => {
    const { shell, settings } = await mount({ load: true, settings: { onboardingDone: true, lastSeenVersion: '0.1.0' } });
    await userEvent.click(await screen.findByTestId('update-notice-action'));
    expect(shell.calls).toContain('settings:about');
    expect(screen.queryByTestId('update-notice')).toBeNull();
    expect(settings.getState().settings.lastSeenVersion).toBe(VERSION);
  });

  it('is in French on a French interface', async () => {
    await i18n.changeLanguage('fr');
    await mount({ load: true, settings: { onboardingDone: true, lastSeenVersion: '0.1.0' } });
    await act(async () => i18n.changeLanguage('fr'));
    expect(await screen.findByTestId('update-notice')).toHaveTextContent(`OpenDive a été mis à jour en ${VERSION}.`);
    expect(screen.getByRole('button', { name: 'Voir les nouveautés' })).toBeInTheDocument();
    await act(async () => i18n.changeLanguage('en'));
  });

  it('stays quiet on the same version, on a first run, and until the settings are loaded', async () => {
    await mount({ load: true, settings: { onboardingDone: true, lastSeenVersion: VERSION } });
    expect(screen.queryByTestId('update-notice')).toBeNull();
    document.body.innerHTML = '';

    const first = await mount({ load: true, settings: { onboardingDone: false, lastSeenVersion: '' } });
    expect(screen.queryByTestId('update-notice')).toBeNull();
    // a first run just records the version
    await waitFor(() => expect(first.settings.getState().settings.lastSeenVersion).toBe(VERSION));
    document.body.innerHTML = '';

    await mount({ load: false, settings: { onboardingDone: true, lastSeenVersion: '0.1.0' } });
    expect(screen.queryByTestId('update-notice')).toBeNull();
  });
});
