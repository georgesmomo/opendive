import { useEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { LANGUAGES } from '@opendive/core';
import i18n, { setLanguage } from '@/i18n';
import { useSettings } from '@/settings/store';
import { GeneralPage } from '../GeneralPage';
import { GetStartedPage } from '../GetStartedPage';
import { setup } from './helpers';

/** What `useAppearance` does in every window: apply `general.language` live. */
function LiveLanguage() {
  const language = useSettings((s) => s.settings.general.language);
  useEffect(() => {
    void setLanguage(language);
  }, [language]);
  return null;
}

afterEach(async () => {
  await setLanguage('en');
  window.localStorage.clear();
});

const picker = () => screen.getByRole('combobox', { name: 'Language · Langue' });
async function choose(user: ReturnType<typeof setup>['user'], name: string | RegExp) {
  await user.click(picker());
  await user.click(await screen.findByRole('option', { name }));
}

describe('interface language control', () => {
  it('General page: a fresh profile is English; "Français" switches live and is saved as an explicit choice', async () => {
    const h = setup();
    h.show(
      <>
        <LiveLanguage />
        <GeneralPage />
      </>,
    );
    expect(h.settings().general.language).toBe('en');
    expect(picker()).toHaveTextContent('English');
    expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();

    await choose(h.user, 'Français');
    expect(h.settings().general).toMatchObject({ language: 'fr', languageSet: true });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Général' })).toBeInTheDocument());
    expect(picker()).toHaveTextContent('Français'); // the label stays readable in both languages

    await choose(h.user, 'English');
    expect(h.settings().general).toMatchObject({ language: 'en', languageSet: true });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument());

    // "Follow the system" is still offered, as an explicit choice
    await choose(h.user, /^Follow the system/);
    expect(h.settings().general).toMatchObject({ language: 'system', languageSet: true });
  });

  it('lists every complete language by its own name; incomplete ones only when previewing, marked', async () => {
    const h = setup();
    h.show(<GeneralPage />);
    await h.user.click(picker());
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent ?? '');
    for (const l of LANGUAGES.filter((x) => x.complete && !x.pseudo)) expect(names).toContain(l.nativeName);
    for (const l of LANGUAGES.filter((x) => !x.complete || x.pseudo)) expect(names.some((n) => n.startsWith(l.nativeName))).toBe(false);
  });

  it('a registered language without its translation yet shows English strings, never raw keys', async () => {
    const untranslated = LANGUAGES.find((l) => !l.complete && !l.pseudo);
    if (!untranslated) return; // every language translated: nothing to check
    await setLanguage(untranslated.code);
    expect(i18n.language).toBe(untranslated.code);
    expect(i18n.t('settings:pages.general')).toBe('General');
    expect(i18n.t('settings:nope.missing')).toBe('');
    expect(document.documentElement.dir).toBe(untranslated.dir);
  });

  it('first-run wizard: the language choice is on the first screen', async () => {
    const h = setup();
    h.show(
      <>
        <LiveLanguage />
        <GetStartedPage />
      </>,
    );
    expect(within(screen.getByTestId('onboarding-language')).getByRole('combobox', { name: 'Language · Langue' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /let's start/i })).toBeInTheDocument();
    await choose(h.user, 'Français');
    expect(h.settings().general).toMatchObject({ language: 'fr', languageSet: true });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Premiers pas', level: 1 })).toBeInTheDocument());
  });

  it('right-to-left languages set dir="rtl" on the document, others ltr', async () => {
    await setLanguage('ar-XB');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('en');
    await setLanguage('fr');
    expect(document.documentElement.dir).toBe('ltr');
  });
});
