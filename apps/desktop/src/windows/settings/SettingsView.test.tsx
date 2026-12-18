import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, beforeEach } from 'vitest';
import '@/i18n';
import i18n from '@/i18n';
import { createBus, createMemoryHub, SETTINGS_PAGES, type SettingsPageId } from '@/app/bus';
import { TooltipProvider } from '@/components/ui/tooltip';
import { setSettingsStoreForTests } from '@/settings/store';
import { createTestSettings } from '@/test/fakes';
import { pageFromSearch, SettingsView } from './SettingsView';

const pages = Object.fromEntries(SETTINGS_PAGES.map((id) => [id, () => <div data-testid="page">{id}</div>])) as unknown as Record<SettingsPageId, React.ComponentType>;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  setSettingsStoreForTests(null);
});

function mount(opts: { search?: string; navigate?: (cb: (p?: string) => void) => () => void; onboardingDone?: boolean } = {}) {
  const store = createTestSettings({ onboardingDone: opts.onboardingDone ?? true });
  setSettingsStoreForTests(store);
  const hub = createMemoryHub();
  const bus = createBus(hub.connect(), 'settings');
  const other = createBus(hub.connect(), 'panel');
  render(
    <TooltipProvider>
      <SettingsView bus={bus} pages={pages} initialSearch={opts.search ?? ''} onNavigate={opts.navigate} />
    </TooltipProvider>,
  );
  return { store, other };
}

describe('settings shell', () => {
  it('lists every page with a translated label and renders the selected one', async () => {
    mount();
    const nav = screen.getByRole('navigation');
    expect(nav.querySelectorAll('button')).toHaveLength(SETTINGS_PAGES.length);
    expect(screen.getByRole('button', { name: 'Providers' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('page')).toHaveTextContent('providers');
    await userEvent.click(screen.getByRole('button', { name: 'Voice' }));
    expect(screen.getByTestId('page')).toHaveTextContent('voice');
  });

  it('starts on Get started until onboarding is done; the URL page wins', () => {
    mount({ onboardingDone: false });
    expect(screen.getByTestId('page')).toHaveTextContent('get-started');
  });

  it('honours ?page= and ignores unknown pages', () => {
    expect(pageFromSearch('?window=settings&page=shortcuts')).toBe('shortcuts');
    expect(pageFromSearch('?page=nope')).toBeUndefined();
    mount({ search: '?window=settings&page=safety' });
    expect(screen.getByTestId('page')).toHaveTextContent('safety');
  });

  it('navigates on a bus request and on a native navigation request', async () => {
    let native: ((p?: string) => void) | null = null;
    const { other } = mount({ navigate: (cb) => ((native = cb), () => {}) });
    await act(async () => other.publish({ type: 'open-settings', page: 'models' }));
    expect(screen.getByTestId('page')).toHaveTextContent('models');
    await act(async () => native?.('about'));
    expect(screen.getByTestId('page')).toHaveTextContent('about');
    await act(async () => native?.('bogus'));
    expect(screen.getByTestId('page')).toHaveTextContent('about');
  });

  it('theme and language switchers write the settings store', async () => {
    const { store } = mount();
    await userEvent.click(screen.getByRole('combobox', { name: 'Theme' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Dark' }));
    expect(store.getState().settings.general.theme).toBe('dark');
    await userEvent.click(screen.getByRole('combobox', { name: 'Language' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Français' }));
    expect(store.getState().settings.general.language).toBe('fr');
  });

  it('shows the version in the sidebar footer; clicking it opens About', async () => {
    mount();
    const v = screen.getByTestId('sidebar-version');
    expect(v).toHaveTextContent(/^v\d+\.\d+\.\d+/);
    expect(screen.getByRole('button', { name: /^OpenDive version \d+\.\d+\.\d+/ })).toBe(v);
    await userEvent.click(v);
    expect(screen.getByTestId('page')).toHaveTextContent('about');
  });
});
