import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { GetStartedPage } from '../GetStartedPage';
import { MODELS, setup } from './helpers';

beforeEach(() => {
  window.localStorage.clear();
});

const cardNamed = (name: RegExp) => screen.getAllByRole('button').find((b) => name.test(b.textContent ?? '') && b.getAttribute('aria-pressed') !== null) as HTMLElement;

describe('onboarding wizard', () => {
  it('happy path: key in secrets, provider added, roles bound, onboardingDone set', async () => {
    const h = setup();
    h.show(<GetStartedPage />);

    await h.user.click(screen.getByRole('button', { name: /let's start/i }));
    await waitFor(() => expect(cardNamed(/^OpenAINeeds/)).toBeTruthy());
    await h.user.click(cardNamed(/^OpenAINeeds/));

    // key step
    const keyInput = await screen.findByLabelText('API key');
    expect(screen.getByRole('button', { name: /^next/i })).toBeDisabled();
    await h.user.type(keyInput, 'sk-test-123');
    await h.user.click(screen.getByRole('button', { name: /save key/i }));
    await screen.findByText('Key saved');
    expect([...h.platform.secretValues.values()]).toEqual(['sk-test-123']);
    const p = h.settings().providers[0]!;
    expect(p.kind).toBe('openai');
    expect(p.apiKeyRef).toBeTruthy();
    expect(JSON.stringify(h.settings())).not.toContain('sk-test-123');
    await h.user.click(screen.getByRole('button', { name: /^next/i }));

    // test step runs automatically
    await screen.findByText('Connected');
    expect(screen.getByText(/123 ms/)).toBeInTheDocument();
    expect(h.router.testConnection).toHaveBeenCalled();
    await h.user.click(screen.getByRole('button', { name: /^next/i }));

    // models: every role already holds the provider's recommended model, refined from the live list
    // (gpt-6.1-terra is not on this account, gpt-5.5 is the next preference)
    await waitFor(() => expect(h.settings().roles.orchestrator).toEqual({ providerId: 'openai', model: 'gpt-5.5' }));
    expect(h.settings().roles.fast).toEqual({ providerId: 'openai', model: 'gpt-5.4-mini' });
    expect(h.settings().roles.vision).toBeNull();
    expect(screen.getByText(/already has the recommended model/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^next/i })).toBeEnabled();
    // a preset still overrides them
    await h.user.click(screen.getByRole('button', { name: /economy/i }));
    await waitFor(() => expect(h.settings().roles.orchestrator).toEqual({ providerId: 'openai', model: 'gpt-5.4-mini' }));
    await h.user.click(screen.getByRole('button', { name: /^next/i }));

    // permissions, autonomy (semi-autopilot already chosen), shortcuts
    await screen.findByText('Screen capture');
    await h.user.click(screen.getByRole('button', { name: /^next/i }));
    const levels = within(await screen.findByTestId('onboarding-autonomy')).getAllByRole('radio');
    expect(levels.map((r) => r.getAttribute('data-level'))).toEqual(['supervised', 'semi', 'full']);
    expect(levels[1]).toHaveAttribute('aria-checked', 'true');
    // picking supervised applies at once; full autopilot would ask first
    await h.user.click(levels[0]!);
    expect(h.settings().safety.autonomy).toBe('supervised');
    await h.user.click(levels[2]!);
    expect(h.settings().safety.autonomy).toBe('supervised');
    expect(screen.getByTestId('settings-autopilot-enable')).toBeInTheDocument();
    await h.user.click(levels[1]!);
    expect(h.settings().safety.autonomy).toBe('semi');
    await h.user.click(screen.getByRole('button', { name: /^next/i }));
    await screen.findByText('Show or hide the panel');
    expect(h.settings().onboardingDone).toBe(false);
    await h.user.click(screen.getByRole('button', { name: /finish/i }));
    expect(h.settings().onboardingDone).toBe(true);
    await screen.findByText('You are ready.');
    expect(screen.getByRole('button', { name: /open the panel/i })).toBeInTheDocument();
  });

  it('finishes right after a passing test when no permission is missing (defaults kept)', async () => {
    const h = setup({ settings: () => ({ providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'k' }] }) });
    h.platform.system.permissions = async () => [{ kind: 'screen-capture', state: 'not-needed' }];
    window.localStorage.setItem('opendive.onboarding.step', 'test');
    window.localStorage.setItem('opendive.onboarding.provider', 'openai');
    h.show(<GetStartedPage />);
    await screen.findByText('Connected');
    await h.user.click(await screen.findByTestId('wizard-finish-early'));
    expect(h.settings().onboardingDone).toBe(true);
    await screen.findByText('You are ready.');
  });

  it('does not offer to finish early while a permission is missing', async () => {
    const h = setup({ settings: () => ({ providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'k' }] }) });
    h.platform.system.permissions = async () => [{ kind: 'screen-capture', state: 'denied' }];
    window.localStorage.setItem('opendive.onboarding.step', 'test');
    window.localStorage.setItem('opendive.onboarding.provider', 'openai');
    h.show(<GetStartedPage />);
    await screen.findByText('Connected');
    expect(screen.queryByTestId('wizard-finish-early')).toBeNull();
  });

  it('a base URL does not replace the key of a provider that needs one (except a local relay)', async () => {
    const h = setup();
    h.show(<GetStartedPage />);
    await h.user.click(screen.getByRole('button', { name: /let's start/i }));
    await waitFor(() => expect(cardNamed(/^OpenAINeeds/)).toBeTruthy());
    await h.user.click(cardNamed(/^OpenAINeeds/));
    const url = await screen.findByLabelText('Base URL');
    await h.user.clear(url);
    await h.user.type(url, 'https://proxy.example.com/v1');
    await h.user.tab();
    await waitFor(() => expect(h.settings().providers[0]!.baseUrl).toBe('https://proxy.example.com/v1'));
    expect(screen.getByRole('button', { name: /^next/i })).toBeDisabled();
    expect(screen.getByText(/needs an API key even at another address/i)).toBeInTheDocument();
    // a relay on this machine may hold the key itself
    await h.user.clear(url);
    await h.user.type(url, 'http://127.0.0.1:8080/v1');
    await h.user.tab();
    await waitFor(() => expect(screen.getByRole('button', { name: /^next/i })).toBeEnabled());
  });

  it('shows the classified error and a hint when the connection fails', async () => {
    const h = setup({
      settings: () => ({ providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'k' }] }),
      router: { testConnection: vi.fn(async () => ({ ok: false, error: 'OpenAI rejected the API key (HTTP 401). Check that the key is correct.' })) },
    });
    window.localStorage.setItem('opendive.onboarding.step', 'test');
    window.localStorage.setItem('opendive.onboarding.provider', 'openai');
    h.show(<GetStartedPage />);
    await screen.findByText('Connection failed');
    expect(screen.getByText(/rejected the API key/)).toBeInTheDocument();
    expect(screen.getByText(/Replace it above and test again/)).toBeInTheDocument();
    // a failed test does not block the wizard
    expect(screen.getByRole('button', { name: /^next/i })).toBeEnabled();
  });

  it('warns when the orchestrator has no tool calling and no vision', async () => {
    const h = setup({
      settings: () => ({
        providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true }],
        roles: { orchestrator: { providerId: 'openai', model: 'text-only-x' } } as never,
      }),
    });
    window.localStorage.setItem('opendive.onboarding.step', 'models');
    h.show(<GetStartedPage />);
    await screen.findByText('This orchestrator has no tool calling');
    expect(screen.getByText('The orchestrator cannot see images')).toBeInTheDocument();
    expect(MODELS.length).toBeGreaterThan(0);
  });

  it('resumes at the stored step and can be skipped', async () => {
    const h = setup();
    window.localStorage.setItem('opendive.onboarding.step', 'permissions');
    h.show(<GetStartedPage />);
    await screen.findByText('Screen capture');
    await h.user.click(screen.getByRole('button', { name: /skip setup/i }));
    expect(h.settings().onboardingDone).toBe(true);
    const nav = screen.getByRole('navigation', { name: /setup steps/i });
    expect(within(nav).getAllByRole('button')).toHaveLength(9);
  });

  it('reports permissions that are not granted with a hint and a settings shortcut', async () => {
    const h = setup();
    h.platform.system.permissions = async () => [{ kind: 'screen-capture', state: 'denied', hint: 'Enable it in System Settings.' }];
    const open = vi.spyOn(h.platform.system, 'openPermissionSettings');
    window.localStorage.setItem('opendive.onboarding.step', 'permissions');
    h.show(<GetStartedPage />);
    await screen.findByText('Enable it in System Settings.');
    await h.user.click(screen.getByRole('button', { name: /open system settings/i }));
    expect(open).toHaveBeenCalledWith('screen-capture');
  });
});
