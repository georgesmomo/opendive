import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { CapturePage } from '../CapturePage';
import { ModelsPage } from '../ModelsPage';
import { ProvidersPage } from '../ProvidersPage';
import { SafetyPage } from '../SafetyPage';
import { ShortcutsPage } from '../ShortcutsPage';
import { VoicePage, visibleDevices } from '../VoicePage';
import { acceleratorFromEvent, isAcceptableAccelerator, shortcutMap } from '../lib/accelerator';
import { hintForError } from '../lib/providers';
import { openai, setup } from './helpers';

describe('Providers page', () => {
  it('CRUD keeps the API key in secrets and out of the settings', async () => {
    const h = setup();
    h.show(<ProvidersPage />);

    await h.user.click(screen.getAllByRole('button', { name: /add provider/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    const card = within(dialog)
      .getAllByRole('button')
      .find((b) => /^OpenAINeeds/.test(b.textContent ?? ''))!;
    await h.user.click(card);

    const settings = () => h.settings();
    expect(settings().providers).toHaveLength(1);
    expect(settings().providers[0]).toMatchObject({ id: 'openai', kind: 'openai', enabled: true });

    await h.user.type(await screen.findByLabelText('API key'), 'sk-secret-456');
    await h.user.click(screen.getByRole('button', { name: /save key/i }));
    await screen.findByText('Key saved');
    expect([...h.platform.secretValues.values()]).toEqual(['sk-secret-456']);
    expect(JSON.stringify(settings())).not.toContain('sk-secret-456');
    const ref = settings().providers[0]!.apiKeyRef!;
    expect(h.platform.secretValues.has(ref)).toBe(true);

    // a second provider of the same kind is allowed and gets its own id
    await h.user.click(screen.getAllByRole('button', { name: /add provider/i })[0]!);
    const dialog2 = await screen.findByRole('dialog');
    await h.user.click(within(dialog2).getAllByRole('button').find((b) => /^OpenAINeeds/.test(b.textContent ?? ''))!);
    expect(settings().providers.map((p) => p.id)).toEqual(['openai', 'openai-2']);

    // edit the label
    const label = screen.getAllByLabelText('Name')[0] as HTMLInputElement;
    await h.user.clear(label);
    await h.user.type(label, 'Work OpenAI');
    expect(settings().providers.some((p) => p.label === 'Work OpenAI')).toBe(true);

    // delete the key then remove the provider
    await h.user.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(h.platform.secretValues.size).toBe(0));
    expect(settings().providers[0]!.apiKeyRef).toBeUndefined();
  });

  it('removing a provider also clears its role bindings and key', async () => {
    const h = setup({
      settings: () => ({
        providers: [openai({ apiKeyRef: 'k1' })],
        roles: { orchestrator: { providerId: 'openai', model: 'gpt-5.5' } } as never,
      }),
    });
    h.platform.secretValues.set('k1', 'sk-x');
    h.show(<ProvidersPage />);
    await h.user.click(screen.getByRole('button', { name: /show or hide details of openai/i }));
    await h.user.click(await screen.findByRole('button', { name: /^remove$/i }));
    await h.user.click(screen.getByRole('button', { name: /yes, remove/i }));
    await waitFor(() => expect(h.settings().providers).toHaveLength(0));
    expect(h.settings().roles.orchestrator).toBeNull();
    expect(h.platform.secretValues.size).toBe(0);
  });

  it('shows the model count and tests the connection', async () => {
    const h = setup({ settings: () => ({ providers: [openai({ apiKeyRef: 'k1' })] }) });
    h.show(<ProvidersPage />);
    await h.user.click(screen.getByRole('button', { name: /show or hide details of openai/i }));
    await waitFor(() => expect(screen.getByTestId('model-count-openai')).toHaveTextContent('3 models'));
    await h.user.click(screen.getByRole('button', { name: /test connection/i }));
    await screen.findByText('Connected');
    expect(screen.getByText(/3 models available/)).toBeInTheDocument();
  });
});

describe('Models page', () => {
  it('role pickers write bindings (provider, then free-text model id)', async () => {
    const h = setup({ settings: () => ({ providers: [openai()] }) });
    h.show(<ModelsPage />);

    const orchestrator = screen.getByRole('combobox', { name: 'Orchestrator - Provider' });
    await h.user.click(orchestrator);
    await h.user.click(await screen.findByRole('option', { name: 'OpenAI' }));
    expect(h.settings().roles.orchestrator).toMatchObject({ providerId: 'openai', model: 'gpt-6.1-terra' });

    const input = screen.getByLabelText('Orchestrator - Model id');
    await h.user.clear(input);
    await h.user.type(input, 'my-custom-model');
    expect(h.settings().roles.orchestrator).toMatchObject({ providerId: 'openai', model: 'my-custom-model' });

    // parameters keep the binding
    const temp = screen.getAllByLabelText('Temperature')[0]!;
    await h.user.type(temp, '0.3');
    expect(h.settings().roles.orchestrator).toMatchObject({ providerId: 'openai', model: 'my-custom-model', temperature: 0.3 });
  });

  it('browses discovered models with capability badges', async () => {
    const h = setup({
      settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'gpt-5.5' } } as never }),
    });
    h.show(<ModelsPage />);
    await h.user.click(screen.getByRole('button', { name: 'Orchestrator - Browse' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('gpt-5.4-mini');
    await h.user.type(within(dialog).getByLabelText('Search models'), 'mini');
    expect(within(dialog).queryByText('text-only-x')).toBeNull();
    await h.user.click(within(dialog).getByText('gpt-5.4-mini'));
    expect(h.settings().roles.orchestrator).toMatchObject({ providerId: 'openai', model: 'gpt-5.4-mini' });
  });

  it('applies a role preset in one click and reports missing roles', async () => {
    const h = setup({ settings: () => ({ providers: [openai()] }) });
    h.show(<ModelsPage />);
    await h.user.click(screen.getByRole('button', { name: /^economy/i }));
    await waitFor(() => expect(h.settings().roles.orchestrator).toEqual({ providerId: 'openai', model: 'gpt-5.4-mini' }));
    expect(h.settings().roles.vision).toBeNull();
    await screen.findByText(/Preset "Economy" applied/);
  });

  it('warns about an orchestrator without tool calling', async () => {
    const h = setup({
      settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'text-only-x' } } as never }),
    });
    h.show(<ModelsPage />);
    await screen.findByText('This orchestrator has no tool calling');
    expect(h.settings().roles.orchestrator?.model).toBe('text-only-x');
  });

  it('flags a realtime model bound to the chat roles and fixes it in one click', async () => {
    const rt = { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' };
    const h = setup({ settings: () => ({ providers: [openai()], roles: { orchestrator: rt, vision: rt, fast: rt } as never }) });
    h.show(<ModelsPage />);
    expect(await screen.findByText('Orchestrator: gpt-realtime-mini-2025-12-15 cannot work')).toBeInTheDocument();
    expect(screen.getAllByText(/Realtime speech-to-speech model: it cannot answer chat requests/).length).toBeGreaterThan(0);
    await h.user.click(screen.getByRole('button', { name: /fix all 3 roles/i }));
    expect(h.settings().roles.orchestrator).toEqual({ providerId: 'openai', model: 'gpt-6.1-terra' });
    expect(h.settings().roles.fast).toEqual({ providerId: 'openai', model: 'gpt-5.4-mini' });
    expect(h.settings().roles.vision).toBeNull();
    await waitFor(() => expect(screen.queryByText(/cannot work/)).toBeNull());
  });

  it('the browse dialog lists compatible models only, recommended first, with an escape hatch', async () => {
    const h = setup({
      settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'gpt-5.5' } } as never }),
      router: {
        listModelsDetailed: async (p) => ({
          source: 'live' as const,
          models: ['gpt-5.5', 'gpt-6.1-terra', 'gpt-realtime-mini', 'whisper-1', 'gpt-5.5-pro'].map((id) => ({ id, label: id, providerId: p.id, capabilities: {} })),
        }),
      },
    });
    h.show(<ModelsPage />);
    await h.user.click(screen.getByRole('button', { name: 'Orchestrator - Browse' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('gpt-6.1-terra');
    const recommended = within(dialog).getByRole('listitem', { name: 'Recommended' });
    expect(within(recommended).getByText('gpt-6.1-terra')).toBeInTheDocument();
    expect(within(recommended).getByText('Default pick for this provider')).toBeInTheDocument();
    expect(within(dialog).getByRole('listitem', { name: 'Also works' })).toHaveTextContent(/gpt-5\.5-pro.*very expensive/);
    expect(within(dialog).queryByText('gpt-realtime-mini')).toBeNull();
    await h.user.click(within(dialog).getByLabelText(/show all models, including 2/i));
    expect(within(dialog).getByRole('listitem', { name: 'Cannot play this role' })).toHaveTextContent(/gpt-realtime-mini/);
  });

  it('tests a role with a tiny real call and reports the provider error readably', async () => {
    const testRole = vi.fn(async () => ({ ok: false, error: { code: 'invalid-key', message: 'OpenAI rejected the API key (HTTP 401).' } }));
    const h = setup({ settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'gpt-5.4-mini' } } as never }), router: { testRole } });
    h.show(<ModelsPage />);
    await h.user.click(screen.getByRole('button', { name: 'Orchestrator - Test this model' }));
    expect(await screen.findByText(/The provider rejected the API key/)).toBeInTheDocument();
    expect(testRole).toHaveBeenCalledWith('orchestrator', { providerId: 'openai', model: 'gpt-5.4-mini' });
    testRole.mockResolvedValueOnce({ ok: true, latencyMs: 420, reply: '' } as never);
    await h.user.click(screen.getByRole('button', { name: 'Orchestrator - Test this model' }));
    expect(await screen.findByText(/Works \(420 ms\)/)).toBeInTheDocument();
  });

  it('writes model and cursor speed', async () => {
    const h = setup();
    h.show(<ModelsPage />);
    await h.user.click(screen.getByRole('combobox', { name: /cursor speed/i }).closest('button') ?? screen.getAllByRole('combobox').at(-1)!);
    await h.user.click(await screen.findByRole('option', { name: 'Instant' }));
    expect(h.settings().speed.cursor).toBe('instant');
  });

  it('speech to text has no language field of its own: it shows the Voice setting', async () => {
    const h = setup({ settings: () => ({ providers: [openai()], roles: { stt: { providerId: 'openai', model: 'whisper-1' } } as never, voice: { language: 'auto', languageSet: true } as never }) });
    h.show(<ModelsPage />);
    expect(screen.queryByLabelText(/language hint/i)).toBeNull();
    expect(screen.getByTestId('stt-spoken-language')).toHaveTextContent('Automatic detection');
    expect(screen.getByRole('button', { name: /change in voice/i })).toBeInTheDocument();
  });

  it('moves an old "Language hint" into the Voice setting once, then removes it', async () => {
    const h = setup({ settings: () => ({ providers: [openai()], roles: { stt: { providerId: 'openai', model: 'whisper-1', language: 'FR' } } as never, voice: { language: 'ui' } as never }) });
    h.show(<ModelsPage />);
    await waitFor(() => expect(h.settings().roles.stt).toEqual({ providerId: 'openai', model: 'whisper-1' }));
    expect(h.settings().voice.language).toBe('fr');
    expect(h.settings().voice.languageSet).toBe(true);
  });

  it('a literal left in the old field never overrides a spoken language the user chose', async () => {
    const h = setup({ settings: () => ({ providers: [openai()], roles: { stt: { providerId: 'openai', model: 'whisper-1', language: 'auto' } } as never, voice: { language: 'de', languageSet: true } as never }) });
    h.show(<ModelsPage />);
    await waitFor(() => expect(h.settings().roles.stt).toEqual({ providerId: 'openai', model: 'whisper-1' }));
    expect(h.settings().voice.language).toBe('de');
  });
});

describe('Capture page', () => {
  it('video mode needs the cost warning to be acknowledged before the mode changes', async () => {
    const h = setup({
      settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'gpt-5.4-mini' } } as never }),
    });
    h.show(<CapturePage />);
    expect(h.settings().capture.mode).toBe('capture');

    await h.user.click(screen.getAllByRole('combobox')[0]!);
    await h.user.click(await screen.findByRole('option', { name: 'Video stream' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Video streaming costs more')).toBeInTheDocument();
    // price known (static table + discovery): an estimate is shown
    await waitFor(() => expect(within(dialog).getByTestId('video-estimate')).toHaveTextContent(/per hour of active video/));
    expect(h.settings().capture.mode).toBe('capture');

    const confirm = within(dialog).getByRole('button', { name: /switch to video/i });
    expect(confirm).toBeDisabled();
    await h.user.click(within(dialog).getByRole('checkbox'));
    await h.user.click(confirm);
    expect(h.settings().capture.mode).toBe('video');
    expect(h.settings().capture.video.costWarningAcknowledged).toBe(true);
  });

  it('says so honestly when the pricing is unknown, and cancelling keeps screenshots', async () => {
    const h = setup({
      settings: () => ({ providers: [openai()], roles: { orchestrator: { providerId: 'openai', model: 'mystery-model' } } as never }),
    });
    h.show(<CapturePage />);
    await h.user.click(screen.getAllByRole('combobox')[0]!);
    await h.user.click(await screen.findByRole('option', { name: 'Video stream' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('video-estimate')).toHaveTextContent(/Unknown pricing for mystery-model/);
    await h.user.click(within(dialog).getByRole('button', { name: /keep screenshots/i }));
    expect(h.settings().capture.mode).toBe('capture');
    expect(h.settings().capture.video.costWarningAcknowledged).toBe(false);
  });

  it('validates numbers inline and writes valid ones immediately', async () => {
    const h = setup();
    h.show(<CapturePage />);
    const min = screen.getByLabelText('Minimum interval');
    await h.user.clear(min);
    await h.user.type(min, '10');
    expect(screen.getByText('Must be at least 50.')).toBeInTheDocument();
    expect(h.settings().capture.minIntervalMs).toBe(500);
    await h.user.clear(min);
    await h.user.type(min, '800');
    expect(h.settings().capture.minIntervalMs).toBe(800);
  });
});

describe('Voice page', () => {
  it('edits the wake phrase and rejects a too-short one', async () => {
    const h = setup();
    h.show(<VoicePage />);
    const phrase = screen.getByLabelText('Wake phrase');
    await h.user.clear(phrase);
    await h.user.type(phrase, 'ok computer');
    expect(h.settings().voice.wakePhrase).toBe('ok computer');
    await h.user.clear(phrase);
    await h.user.type(phrase, 'x');
    expect(screen.getByText('The phrase must have at least 2 characters.')).toBeInTheDocument();
    expect(h.settings().voice.wakePhrase).toBe('ok computer');
  });

  it('greys the realtime engine and lists local models with download progress', async () => {
    const h = setup();
    h.platform.audio.models = [
      { id: 'whisper-base', kind: 'stt', label: 'Whisper base', sizeMb: 142, installed: false },
      { id: 'supertonic-3', kind: 'tts', label: 'Supertonic 3', sizeMb: 260, installed: true },
    ];
    h.platform.audio.downloadLocalModel = async (id) => {
      h.platform.audio.models = h.platform.audio.models.map((m) => (m.id === id ? { ...m, installed: true } : m));
    };
    h.show(<VoicePage />);
    await screen.findByText('Whisper base');
    expect(screen.getByText(/142 MB/)).toBeInTheDocument();
    await h.user.click(screen.getByRole('combobox', { name: /engine/i }));
    expect(await screen.findByRole('option', { name: /realtime \(coming soon\)/i })).toHaveAttribute('aria-disabled', 'true');
    await h.user.keyboard('{Escape}');
    await h.user.click(screen.getByRole('button', { name: /download/i }));
    await waitFor(() => expect(screen.getAllByText('Installed').length).toBeGreaterThan(1));
  });

  it('shows native failures inline (test voice)', async () => {
    const h = setup();
    h.platform.audio.synthesizeImpl = async () => {
      throw new Error('model not installed');
    };
    h.show(<VoicePage />);
    await h.user.click(screen.getByRole('button', { name: /^play$/i }));
    await screen.findByText(/Test failed: model not installed/);
  });

  it('microphone test: native probe reports a clear verdict (works / no sound)', async () => {
    const h = setup();
    const probes: unknown[] = [];
    const base = { device: 'Fake mic @ 48000 Hz', sampleRate: 48000, durationMs: 6000, blocks: 600, samples: 288000, maxGapMs: 12, rmsDbfs: -31, rawRmsDbfs: -31, peakDbfs: -9, dcOffset: 0, levelMean: 0.4, levelMax: 0.8, levels: 58 };
    let next = base;
    (h.platform.audio as unknown as { probeInput: unknown }).probeInput = async (opts: unknown, onLevel?: (l: number) => void) => {
      probes.push(opts);
      onLevel?.(0.5);
      return next;
    };
    h.show(<VoicePage />);
    await h.user.click(screen.getByTestId('mic-test-button'));
    await screen.findByText(/Fake mic @ 48000 Hz: sound received, average -31 dBFS/);
    expect(probes).toEqual([{ ms: 6000 }]);
    next = { ...base, samples: 0, blocks: 0, levelMax: 0 };
    await h.user.click(screen.getByTestId('mic-test-button'));
    await screen.findByText(/sent no sound at all/);
  });

  it('hides ALSA pseudo devices and puts the default first', () => {
    const devs = [
      { id: 'hw:0,0', name: 'hw:CARD=PCH,DEV=0', default: false },
      { id: 'mic2', name: 'USB Mic', default: false },
      { id: 'sysdefault', name: 'sysdefault', default: false },
      { id: 'pulse', name: 'Built-in microphone', default: true },
    ];
    expect(visibleDevices(devs).map((d) => d.id)).toEqual(['pulse', 'mic2']);
    expect(visibleDevices(devs, 'sysdefault').map((d) => d.id)).toContain('sysdefault');
  });
});

describe('Shortcuts page', () => {
  it('records a combination and reports conflicts live', async () => {
    const h = setup();
    h.show(<ShortcutsPage />);

    const stop = screen.getByRole('button', { name: 'Stop the agent' });
    await h.user.click(stop);
    await h.user.keyboard('{Control>}{Alt>}k{/Alt}{/Control}');
    expect(h.settings().shortcuts.stop).toBe('Ctrl+Alt+K');

    // bind the same combination to the toggle: both rows are flagged
    const toggle = screen.getByRole('button', { name: 'Show or hide the panel' });
    await h.user.click(toggle);
    await h.user.keyboard('{Control>}{Alt>}k{/Alt}{/Control}');
    expect(h.settings().shortcuts.togglePanel).toBe('Ctrl+Alt+K');
    await waitFor(() => expect(screen.getAllByText(/Already used by/).length).toBe(2));

    // reset to default clears the conflict
    await h.user.click(screen.getByRole('button', { name: 'Show or hide the panel - Reset to default' }));
    expect(h.settings().shortcuts.togglePanel).toBe('Ctrl+Space');
    await waitFor(() => expect(screen.queryAllByText(/Already used by/)).toHaveLength(0));
  });

  it('refuses a bare letter, clears, and reports native registration failures', async () => {
    const h = setup();
    h.platform.system.setShortcuts = async () => ({ failed: ['togglePanel'] });
    h.show(<ShortcutsPage />);
    const stop = screen.getByRole('button', { name: 'Stop the agent' });
    await h.user.click(stop);
    await h.user.keyboard('a');
    await screen.findByText(/Add a modifier/);
    expect(h.settings().shortcuts.stop).toBe('Ctrl+Shift+Escape');
    await h.user.keyboard('{Escape}');
    await h.user.click(screen.getByRole('button', { name: 'Stop the agent - Clear' }));
    expect(h.settings().shortcuts.stop).toBe('');
    await screen.findByText('Some shortcuts could not be registered', undefined, { timeout: 2000 });
    expect(screen.getByText(/the system refused this shortcut/i)).toBeInTheDocument();
  });

  it('explains the Wayland fallback', async () => {
    const h = setup();
    h.platform.system.os = async () => ({ platform: 'linux', version: 'x', sessionType: 'wayland' });
    h.show(<ShortcutsPage />);
    await screen.findByText('Global shortcuts on Wayland');
    expect(screen.getByText('opendive --toggle')).toBeInTheDocument();
  });

  it('toggles double-escape', async () => {
    const h = setup();
    h.show(<ShortcutsPage />);
    await h.user.click(screen.getByRole('switch', { name: /double-press escape/i }));
    expect(h.settings().shortcuts.doubleEscapeStops).toBe(false);
  });
});

describe('Safety page', () => {
  it('edits the block and allow lists, policy, shell opt-in and budgets', async () => {
    const h = setup();
    h.show(<SafetyPage />);

    const blocked = screen.getByLabelText('Blocked apps - Add');
    await h.user.type(blocked, 'slack{Enter}');
    expect(h.settings().safety.blockedApps).toContain('slack');
    await h.user.click(screen.getByRole('button', { name: 'Remove slack' }));
    expect(h.settings().safety.blockedApps).not.toContain('slack');

    await h.user.type(screen.getByLabelText('Allowed apps - Add'), 'firefox{Enter}');
    expect(h.settings().safety.allowedApps).toEqual(['firefox']);

    // there is no shell tool: the switch is shown off and disabled, with the reason
    const shell = screen.getByRole('switch', { name: /allow shell commands/i });
    expect(shell).toBeDisabled();
    expect(shell).not.toBeChecked();
    expect(screen.getByText(/no shell tool/i)).toBeInTheDocument();

    const daily = screen.getByLabelText('Daily cap');
    await h.user.clear(daily);
    await h.user.type(daily, '5');
    expect(h.settings().budget.dailyUsd).toBe(5);

    const steps = screen.getByLabelText('Max steps per task');
    await h.user.clear(steps);
    await h.user.type(steps, '0');
    expect(screen.getByText('Must be at least 1.')).toBeInTheDocument();
    expect(h.settings().safety.maxStepsPerTask).toBe(50);
  });

  it('suggests installed apps', async () => {
    const h = setup();
    h.platform.desktop.installedApps = [{ name: 'Firefox', id: 'firefox.desktop' }];
    h.show(<SafetyPage />);
    await waitFor(() => expect(document.querySelector('datalist option[value="firefox"]')).not.toBeNull());
  });

  it('has the panel window toggles (always on top, dock and taskbar), both on by default', async () => {
    const h = setup();
    h.show(<SafetyPage />);
    const onTop = screen.getByRole('switch', { name: /keep the panel on top/i });
    const taskbar = screen.getByRole('switch', { name: /show in the dock and taskbar/i });
    expect(onTop).toBeChecked();
    expect(taskbar).toBeChecked();
    await h.user.click(onTop);
    await h.user.click(taskbar);
    expect(h.settings().general.window).toEqual({ alwaysOnTop: false, showInTaskbar: false });
    await h.user.click(onTop);
    expect(h.settings().general.window).toEqual({ alwaysOnTop: true, showInTaskbar: false });
  });

  it('toggles sensitive kinds', async () => {
    const h = setup();
    h.show(<SafetyPage />);
    await h.user.click(screen.getByRole('checkbox', { name: 'Deleting or overwriting something' }));
    expect(h.settings().safety.sensitiveKinds).not.toContain('delete');
  });

  it('autonomy: supervised at once, full only after the warning; always-allowed kinds can be revoked', async () => {
    const h = setup({ settings: (s) => ({ safety: { ...s.safety, alwaysAllow: ['shell', 'action:click'] } }) });
    h.show(<SafetyPage />);
    const group = screen.getByTestId('settings-autonomy');
    await h.user.click(within(group).getByRole('radio', { name: /^Supervised/ }));
    expect(h.settings().safety).toMatchObject({ autonomy: 'supervised', confirm: 'always' });
    await h.user.click(within(group).getByRole('radio', { name: /^Full autopilot/ }));
    expect(h.settings().safety.autonomy).toBe('supervised');
    const confirm = screen.getByRole('button', { name: /Turn on full autopilot/ });
    expect(confirm).toBeDisabled();
    await h.user.click(screen.getByRole('checkbox', { name: /I understand/ }));
    await h.user.click(confirm);
    expect(h.settings().safety).toMatchObject({ autonomy: 'full', confirm: 'never', fullAutopilot: { acknowledged: true } });
    // the list of kinds allowed for good, in words, with Revoke
    const list = screen.getByTestId('always-allowed');
    expect(list).toHaveTextContent('Commands that change something');
    expect(list).toHaveTextContent('Clicks');
    await h.user.click(within(list).getAllByRole('button', { name: 'Revoke' })[0]!);
    expect(h.settings().safety.alwaysAllow).toEqual(['action:click']);
    // a sub-option of full autopilot
    await h.user.click(screen.getByRole('switch', { name: /Keep the block list/ }));
    expect(h.settings().safety.fullAutopilot?.keepBlockList).toBe(false);
  });
});

describe('helpers', () => {
  it('builds accelerators from key events', () => {
    const base = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
    expect(acceleratorFromEvent({ ...base, code: 'KeyK', key: 'k', ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+K');
    expect(acceleratorFromEvent({ ...base, code: 'Space', key: ' ', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+Space');
    expect(acceleratorFromEvent({ ...base, code: 'ControlLeft', key: 'Control', ctrlKey: true })).toBeNull();
    expect(acceleratorFromEvent({ ...base, code: 'ArrowUp', key: 'ArrowUp', metaKey: true })).toBe('Super+Up');
    expect(isAcceptableAccelerator('K')).toBe(false);
    expect(isAcceptableAccelerator('F5')).toBe(true);
    expect(shortcutMap({ stop: 'Ctrl+X', pushToTalk: '', doubleEscapeStops: true }, { s1: 'Alt+1' })).toEqual({ stop: 'Ctrl+X', 'skill:s1': 'Alt+1' });
  });

  it('maps classified error text to a hint', () => {
    expect(hintForError('OpenAI rejected the API key (HTTP 401).', 'openai')).toBe('invalidKey');
    expect(hintForError('Ollama answered 404 Not Found. The base URL is probably wrong', 'ollama')).toBe('baseUrl');
    expect(hintForError('Could not reach localhost:11434 (connection refused)', 'ollama')).toBe('unreachableLocal');
    expect(hintForError('Could not reach api.openai.com', 'openai')).toBe('unreachable');
    expect(hintForError('something weird', 'openai')).toBe('generic');
  });
});
