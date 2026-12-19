import { describe, expect, it, vi } from 'vitest';
import { createMemoryHub, createBus } from '@/app/bus';
import { createFakeRuntime, createFakeShell, createTestSettings, makeSkill } from '@/test/fakes';
import { createPanelController } from './controller';

async function setup(opts: Parameters<typeof createFakeRuntime>[0] = {}, patch = {}) {
  const fr = createFakeRuntime(opts);
  const shell = createFakeShell();
  const settings = createTestSettings(patch);
  const controller = createPanelController({ runtime: fr.runtime, settings, shell });
  await controller.start();
  return { ...fr, shell, settings, controller };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Cloud speech roles, so the voice mode has what it needs. */
const SPEECH_ROLES = { roles: { orchestrator: { providerId: 'p', model: 'm' }, stt: { providerId: 'openai', model: 'whisper-1' }, tts: { providerId: 'openai', model: 'tts-1' } } };

describe('panel controller', () => {
  it('folds session events into the transcript', async () => {
    const { controller, session } = await setup();
    session.emit(
      { type: 'user-message', id: 'u1', text: 'hello', via: 'text' },
      { type: 'status', status: 'thinking', detail: 'Reading the screen' },
      { type: 'assistant-message', id: 'a1', text: 'Hi' },
    );
    const t = controller.store.getState().transcript;
    expect(t.items.map((i) => i.kind)).toEqual(['user', 'assistant']);
    expect(t.status).toBe('thinking');
    expect(t.statusDetail).toBe('Reading the screen');
  });

  it('send(): restores focus first, then session.send; empty text is ignored', async () => {
    const { controller, session, beforeTask } = await setup();
    controller.send('   ');
    controller.send('open the mail app', 'text');
    await tick();
    expect(beforeTask).toHaveBeenCalledTimes(1);
    expect(session.sent).toEqual([{ text: 'open the mail app', opts: { via: 'text' } }]);
    expect(controller.store.getState().expanded).toBe(true);
  });

  it('send() with no configured model opens the get-started page instead', async () => {
    const fr = createFakeRuntime();
    const shell = createFakeShell();
    const settings = createTestSettings({ roles: { orchestrator: null } });
    const controller = createPanelController({ runtime: fr.runtime, settings, shell });
    await controller.start();
    expect(controller.send('hi')).toBe(false);
    await tick();
    expect(shell.calls).toContain('settings:get-started');
    expect(fr.session.sent).toHaveLength(0);
  });

  it('confirm approve / deny reaches session.confirm and updates the card', async () => {
    const { controller, session } = await setup();
    const call = { id: 'c1', name: 'click', input: {}, summary: 'Click Send', sensitive: { kind: 'send-message', reason: 'Sends an email' } };
    session.emit({ type: 'status', status: 'awaiting-confirmation' }, { type: 'confirmation-request', id: 'c1', call });
    controller.confirm('c1', true);
    expect(session.confirmations).toEqual([['c1', true]]);
    const card = controller.store.getState().transcript.items.find((i) => i.kind === 'confirmation');
    expect(card).toMatchObject({ state: 'approved' });

    session.emit({ type: 'confirmation-request', id: 'c2', call: { ...call, id: 'c2' } });
    controller.confirm('c2', false);
    expect(session.confirmations[1]).toEqual(['c2', false]);
  });

  it('answer() sends the text to the session and marks the question answered', async () => {
    const { controller, session } = await setup();
    session.emit({ type: 'status', status: 'awaiting-user' }, { type: 'question', id: 'q1', text: 'Which one?', choices: ['A', 'B'] });
    controller.answer('q1', 'B');
    expect(session.answers).toEqual([['q1', 'B']]);
    expect(controller.store.getState().transcript.items.find((i) => i.kind === 'question')).toMatchObject({ state: 'answered', answer: 'B' });
  });

  it('double Escape stops a running task, a single one does not', async () => {
    const { controller, session } = await setup();
    session.emit({ type: 'status', status: 'acting' });
    expect(controller.escape(1000)).toBe(false);
    expect(controller.escape(1300)).toBe(true);
    await tick();
    expect(session.stopped).toBe(1);
    // Slow presses never count.
    session.emit({ type: 'status', status: 'acting' });
    expect(controller.escape(5000)).toBe(false);
    expect(controller.escape(6000)).toBe(false);
  });

  it('double Escape honours shortcuts.doubleEscapeStops = false', async () => {
    const { controller, session } = await setup({}, { shortcuts: { doubleEscapeStops: false } });
    session.emit({ type: 'status', status: 'acting' });
    controller.escape(1000);
    expect(controller.escape(1200)).toBe(false);
    expect(session.stopped).toBe(0);
  });

  it('takeover: card appears, resume and stop reach the session', async () => {
    const { controller, session, shell } = await setup();
    session.emit({ type: 'status', status: 'acting' }, { type: 'takeover', by: 'mouse' }, { type: 'status', status: 'paused' });
    expect(controller.store.getState().transcript.items.at(-1)).toMatchObject({ kind: 'takeover', state: 'active' });
    controller.resume();
    await tick(); // focus is handed back to the target app first
    expect(session.resumed).toBe(1);
    await controller.stop();
    expect(session.stopped).toBe(1);
    expect(shell.calls).toContain('takeover.cancel');
  });

  it('starts the takeover watcher when a task starts and stops it when it ends', async () => {
    const { session, shell, platform } = await setup();
    const acting: boolean[] = [];
    (platform.overlay as unknown as { setActing: (a: boolean) => Promise<void> }).setActing = async (a) => void acting.push(a);
    session.emit({ type: 'status', status: 'thinking' }, { type: 'status', status: 'acting' });
    expect(shell.calls.filter((c) => c === 'takeover.start')).toHaveLength(1);
    session.emit({ type: 'status', status: 'idle' });
    expect(shell.calls).toContain('takeover.stop');
    expect(acting).toEqual([true, true, false]);
    expect(shell.trayStates.at(-1)).toMatchObject({ acting: false, paused: false });
  });

  it('keeps the tray Resume and Stop items enabled while a task is paused', async () => {
    const { session, shell } = await setup();
    session.emit({ type: 'status', status: 'acting' }, { type: 'status', status: 'paused' });
    expect(shell.trayStates.at(-1)).toMatchObject({ acting: true, paused: true });
  });

  it('mode switch updates the session and the tray; cycleMode wraps around', async () => {
    const { controller, session, shell } = await setup();
    controller.setMode('guide');
    expect(session.mode).toBe('guide');
    expect(controller.store.getState().mode).toBe('guide');
    expect(shell.trayStates.at(-1)).toMatchObject({ mode: 'guide' });
    controller.cycleMode();
    expect(session.mode).toBe('ask');
    controller.cycleMode();
    expect(session.mode).toBe('act');
  });

  it('retry re-sends the last user message', async () => {
    const { controller, session } = await setup();
    session.emit({ type: 'user-message', id: 'u', text: 'do it', via: 'text' }, { type: 'error', message: 'boom', recoverable: true });
    controller.retry();
    await tick();
    expect(session.sent.at(-1)?.text).toBe('do it');
  });

  it('retry re-sends the task, not the answer given to a question during it', async () => {
    const { controller, session } = await setup();
    session.emit(
      { type: 'user-message', id: 'u1', text: 'book a table', via: 'text' },
      { type: 'status', status: 'thinking' },
      { type: 'question', id: 'q', text: 'Which day?' },
      { type: 'status', status: 'awaiting-user' },
      { type: 'user-message', id: 'u2', text: 'Friday', via: 'text' },
      { type: 'error', message: 'boom', recoverable: true },
      { type: 'status', status: 'error' },
    );
    controller.retry();
    await tick();
    expect(session.sent.at(-1)?.text).toBe('book a table');
  });

  describe('shortcuts and tray', () => {
    it('registers shortcuts from settings (and skill hotkeys), skipping empty ones', async () => {
      const { platform } = await setup(
        { skills: [makeSkill({ id: 'weekly' })] },
        { shortcuts: { stop: '' }, skills: { hotkeys: { weekly: 'Ctrl+Alt+R' } } },
      );
      expect(platform.shortcuts.togglePanel).toBeTruthy();
      expect(platform.shortcuts.stop).toBeUndefined();
      expect(platform.shortcuts['skill:weekly']).toBe('Ctrl+Alt+R');
      expect(platform.shortcuts.doubleEscapeStops).toBeUndefined();
    });

    it('registers the hotkey written in a SKILL.md unless the settings override it', async () => {
      const { platform } = await setup(
        { skills: [makeSkill({ id: 'weekly', hotkey: 'Ctrl+Alt+W' }), makeSkill({ id: 'notes', hotkey: 'Ctrl+Alt+N' })] },
        { skills: { hotkeys: { notes: '' } } },
      );
      await tick();
      expect(platform.shortcuts['skill:weekly']).toBe('Ctrl+Alt+W');
      expect(platform.shortcuts['skill:notes']).toBeUndefined();
    });

    it('re-registers when the shortcut settings change', async () => {
      const { platform, settings } = await setup();
      settings.getState().update({ shortcuts: { togglePanel: 'Ctrl+Shift+K' } });
      await tick();
      expect(platform.shortcuts.togglePanel).toBe('Ctrl+Shift+K');
    });

    it('handles the native shortcut events', async () => {
      const { platform, session, shell, controller } = await setup({ voice: true }, SPEECH_ROLES);
      platform.fireShortcut('togglePanel');
      expect(shell.calls).toContain('panel.toggle');
      session.emit({ type: 'status', status: 'acting' });
      platform.fireShortcut('stop');
      await tick();
      expect(session.stopped).toBe(1);
      platform.fireShortcut('cycleMode');
      expect(controller.store.getState().mode).toBe('guide');
      platform.fireShortcut('toggleVoiceText');
      await vi.waitFor(() => expect(controller.store.getState().inputMode).toBe('voice'));
      platform.fireShortcut('openSettings');
      expect(shell.calls).toContain('settings:');
    });

    it('push-to-talk: pressed then released drive the voice controller', async () => {
      const { platform, voice } = await setup({ voice: true });
      platform.fireShortcut('pushToTalk', 'pressed');
      await tick();
      platform.fireShortcut('pushToTalk', 'released');
      expect(voice?.calls).toEqual(expect.arrayContaining(['pttDown', 'pttUp']));
      expect(voice!.calls.indexOf('pttDown')).toBeLessThan(voice!.calls.indexOf('pttUp'));
    });

    it('`--shortcut voiceToggle` (pressed + released) is ONE mic click: one tap, never a hold-and-release', async () => {
      const { platform, voice } = await setup({ voice: true }, SPEECH_ROLES);
      const toggles: number[] = [];
      (voice as unknown as { toggleListen: () => void }).toggleListen = () => toggles.push(1);
      platform.fireShortcut('voiceToggle', 'pressed');
      platform.fireShortcut('voiceToggle', 'released');
      await tick();
      await tick();
      expect(toggles).toHaveLength(1);
      expect(voice!.calls).not.toContain('pttDown');
      expect(voice!.calls).not.toContain('pttUp');
    });

    it('a skill hotkey shows the panel and prefills the composer', async () => {
      const { platform, shell, controller } = await setup({ skills: [makeSkill({ id: 'weekly' })] }, { skills: { hotkeys: { weekly: 'Ctrl+Alt+R' } } });
      platform.fireShortcut('skill:weekly');
      expect(shell.calls).toContain('panel.show');
      expect(controller.store.getState().prefill?.text).toBe('/weekly ');
    });

    it('tray actions: mode, pause, resume, stop', async () => {
      const { shell, session, controller } = await setup();
      session.emit({ type: 'status', status: 'acting' });
      shell.fireTray({ action: 'mode', mode: 'ask' });
      expect(controller.store.getState().mode).toBe('ask');
      shell.fireTray({ action: 'pause' });
      expect(session.paused).toBe(1);
      shell.fireTray({ action: 'resume' });
      await tick();
      expect(session.resumed).toBe(1);
      shell.fireTray({ action: 'stop' });
      await tick();
      expect(session.stopped).toBe(1);
    });
  });

  describe('voice', () => {
    it('starts the voice controller when voice is enabled and mirrors its events', async () => {
      const { voice, controller } = await setup({ voice: true });
      expect(voice?.calls).toContain('start');
      voice!.emit({ type: 'state', state: 'listening' });
      voice!.emit({ type: 'level', level: 0.6 });
      voice!.emit({ type: 'partial', text: 'reply to Sarah' });
      const s = controller.store.getState();
      expect(s.voice).toMatchObject({ available: true, state: 'listening', level: 0.6 });
      expect(s.transcript.partial).toBe('reply to Sarah');
      voice!.emit({ type: 'error', message: 'No microphone' });
      expect(controller.store.getState().notice).toBe('No microphone');
    });

    it('exposes phases (armed → listening, waiting-agent → thinking) and translated errors with a way forward', async () => {
      const { voice, controller } = await setup({ voice: true });
      voice!.emit({ type: 'state', state: 'armed' });
      expect(controller.store.getState().voice.phase).toBe('listening');
      voice!.emit({ type: 'state', state: 'waiting-agent' });
      expect(controller.store.getState().voice.phase).toBe('thinking');
      voice!.emit({ type: 'error', code: 'no-speech', message: 'No speech was heard.' });
      voice!.emit({ type: 'state', state: 'idle' });
      let s = controller.store.getState();
      expect(s.voice.phase).toBe('error');
      expect(s.voice.lastError).toMatchObject({ code: 'no-speech', action: 'voice-settings' });
      expect(s.notice).toMatch(/didn't hear anything/);
      expect(s.noticeAction).toEqual({ page: 'voice', label: 'Voice settings' });
      voice!.emit({ type: 'error', code: 'stt', message: 'OpenAI rejected the API key (HTTP 401).' });
      s = controller.store.getState();
      expect(s.notice).toBe('Speech recognition failed: OpenAI rejected the API key (HTTP 401).');
      expect(s.noticeAction?.page).toBe('providers');
      // The next turn clears the error.
      voice!.emit({ type: 'state', state: 'listening' });
      s = controller.store.getState();
      expect(s.voice.phase).toBe('listening');
      expect(s.voice.lastError).toBeUndefined();
    });

    it('mic click: push-to-talk → tap to talk (toggleListen); hands-free → enters the voice mode; voice off → settings', async () => {
      const { voice, controller, shell, settings } = await setup({ voice: true }, SPEECH_ROLES);
      const toggles: number[] = [];
      (voice as unknown as { toggleListen: () => void }).toggleListen = () => toggles.push(1);
      await controller.micClick();
      await controller.micClick();
      expect(toggles).toHaveLength(2);
      settings.getState().update({ voice: { trigger: 'hands-free' } });
      await tick();
      const before = voice!.calls.length;
      await controller.micClick();
      expect(voice!.calls.slice(before)).toContain('startConversation');
      // in the mode, the mic button mutes / unmutes (a setting, the task goes on)…
      await controller.micClick();
      expect(toggles).toHaveLength(2);
      expect(settings.getState().settings.voice.micMuted).toBe(true);
      voice!.emit({ type: 'conversation', active: true, muted: true });
      await controller.micClick();
      expect(settings.getState().settings.voice.micMuted).toBe(false);
      voice!.emit({ type: 'conversation', active: true, muted: false });
      // …and interrupts the answer while it plays (toggleListen)
      (voice as unknown as { state: string }).state = 'speaking';
      await controller.micClick();
      expect(toggles).toHaveLength(3);
      settings.getState().update({ voice: { enabled: false } });
      await tick();
      await controller.micClick();
      expect(shell.calls.join(' ')).toMatch(/settings.*voice|voice.*settings|openSettings/);
    });

    it('voice mode: a task that ends without a word, an error, a confirmation are said aloud; spoken answers off → silent', async () => {
      const { voice, controller, session, settings } = await setup({ voice: true }, SPEECH_ROLES);
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().voice.conversation).toBe(true));
      session.emit({ type: 'user-message', id: 'u1', text: 'ferme la fenêtre', via: 'voice' });
      session.emit({ type: 'done', summary: '', steps: 3, durationMs: 1000 });
      session.emit({ type: 'user-message', id: 'u2', text: 'ouvre le site', via: 'voice' });
      session.emit({ type: 'assistant-message', id: 'a', text: 'Voilà le site.' });
      session.emit({ type: 'done', summary: 'Voilà le site.', steps: 2, durationMs: 1000 });
      session.emit({ type: 'error', message: 'The model provider refused the request.', recoverable: true });
      session.emit({ type: 'confirmation-request', id: 'c1', call: { id: 'x', name: 'click', input: {}, summary: 'Click Send' } });
      expect(voice!.said).toHaveLength(3); // done (no text of its own), error, confirmation — not the summary twice
      controller.setReplyAloud(false);
      expect(settings.getState().settings.voice.replyAloud).toBe(false);
      session.emit({ type: 'error', message: 'Again.', recoverable: true });
      expect(voice!.said).toHaveLength(3);
      // mute: a setting, the task is untouched; the push-to-talk key unmutes in the mode
      controller.setMicMuted(true);
      expect(voice!.calls).toContain('mute');
      expect(settings.getState().settings.voice.micMuted).toBe(true);
      voice!.emit({ type: 'conversation', active: true, muted: true });
      controller.handleShortcut('pushToTalk', 'pressed');
      expect(voice!.calls).toContain('unmute');
      expect(settings.getState().settings.voice.micMuted).toBe(false);
    });

    it('mic click without toggleListen (demo voice) emulates the tap with press / release', async () => {
      const { voice, controller } = await setup({ voice: true });
      await controller.micClick();
      expect(voice!.calls).toContain('pttDown');
      voice!.emit({ type: 'state', state: 'listening' });
      await controller.micClick();
      expect(voice!.calls).toContain('pttUp');
    });

    it('"Switch to voice" opens the conversation mode; the same button, Esc or hiding the panel leave it', async () => {
      const { voice, controller, shell } = await setup({ voice: true }, SPEECH_ROLES);
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().inputMode).toBe('voice'));
      expect(voice!.calls).toContain('startConversation');
      expect(controller.store.getState().voice).toMatchObject({ conversation: true, muted: false, state: 'armed' });
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().inputMode).toBe('text'));
      expect(voice!.calls).toContain('stopConversation');
      // Esc
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().voice.conversation).toBe(true));
      expect(controller.escape(1000)).toBe(true);
      await vi.waitFor(() => expect(controller.store.getState().voice.conversation).toBe(false));
      // hiding the panel
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().voice.conversation).toBe(true));
      shell.fireVisibility(false);
      await vi.waitFor(() => expect(controller.store.getState().voice.conversation).toBe(false));
    });

    it('"Switch to voice" without any speech model explains what to configure instead of doing nothing', async () => {
      const { voice, controller } = await setup({ voice: true });
      controller.toggleInputMode();
      await vi.waitFor(() => expect(controller.store.getState().notice).toBeTruthy());
      expect(voice!.calls).not.toContain('startConversation');
      expect(controller.store.getState().inputMode).toBe('text');
      expect(controller.store.getState().noticeAction?.page).toBe('models');
    });

    it('stopping the task also interrupts speech', async () => {
      const { controller, voice } = await setup({ voice: true });
      await controller.stop();
      expect(voice?.calls).toContain('interrupt');
    });

    it('is optional: no voice controller means available = false', async () => {
      const { controller } = await setup();
      expect(controller.store.getState().voice.available).toBe(false);
      controller.pttDown(); // must not throw
    });
  });

  it('reloads skills when another window saved settings', async () => {
    const fr = createFakeRuntime();
    const hub = createMemoryHub();
    const mine = createBus(hub.connect(), 'panel');
    const other = createBus(hub.connect(), 'settings');
    const controller = createPanelController({ runtime: fr.runtime, settings: createTestSettings(), shell: createFakeShell(), bus: mine });
    await controller.start();
    const reload = fr.runtime.skills.reload as ReturnType<typeof vi.fn>;
    reload.mockClear();
    other.publish({ type: 'settings-changed' });
    expect(reload).toHaveBeenCalled();
  });

  it('remembers the expanded state', async () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const fr = createFakeRuntime();
    const c1 = createPanelController({ runtime: fr.runtime, settings: createTestSettings(), shell: createFakeShell(), storage });
    expect(c1.store.getState().expanded).toBe(false);
    c1.setExpanded(true);
    const c2 = createPanelController({ runtime: fr.runtime, settings: createTestSettings(), shell: createFakeShell(), storage });
    expect(c2.store.getState().expanded).toBe(true);
  });

  it('exposes an incompatible chat model with a one-click fix (realtime model as orchestrator)', async () => {
    const rt = { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' };
    const { controller, settings } = await setup({}, { providers: [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true }], roles: { orchestrator: rt, vision: rt, fast: rt } });
    const issue = controller.store.getState().modelIssue;
    expect(issue).toMatchObject({ role: 'orchestrator', model: rt.model, fixModel: 'gpt-6.1-terra' });
    expect(issue!.text).toMatch(/realtime speech-to-speech model.*gpt-6\.1-terra/);
    controller.fixModels();
    expect(settings.getState().settings.roles).toMatchObject({ orchestrator: { model: 'gpt-6.1-terra' }, fast: { model: 'gpt-5.4-mini' }, vision: null });
    expect(controller.store.getState().modelIssue).toBeNull();
  });

  it('shows provider errors translated from their code', async () => {
    const { controller, session } = await setup();
    session.emit({ type: 'error', message: 'raw english', recoverable: false, code: 'llm.quota', params: { provider: 'OpenAI', detail: 'You exceeded your current quota' } });
    const err = controller.store.getState().transcript.items.find((i) => i.kind === 'error');
    expect(err).toMatchObject({ message: expect.stringMatching(/^OpenAI: the account is out of credit.*You exceeded your current quota/) });
  });

  describe('new conversation', () => {
    const talk = (session: Awaited<ReturnType<typeof setup>>['session']) =>
      session.emit(
        { type: 'user-message', id: 'u1', text: 'first request', via: 'text' },
        { type: 'status', status: 'thinking' },
        { type: 'usage', usage: { role: 'orchestrator', providerId: 'p', model: 'm', inputTokens: 10, outputTokens: 5, images: 0, costUsd: 0.5 } },
        { type: 'done', summary: 'ok', steps: 2, durationMs: 100 },
        { type: 'status', status: 'idle' },
      );

    it('idle: closes the session, clears the transcript and counters, focuses the composer, keeps the mode', async () => {
      const { controller, session } = await setup();
      talk(session);
      controller.setMode('guide');
      const before = controller.store.getState();
      expect(before.transcript.items.length).toBeGreaterThan(0);
      await controller.newConversation();
      const s = controller.store.getState();
      expect(session.newConversations).toEqual(['idle']);
      expect(session.stopped).toBe(0);
      expect(s.transcript.items).toEqual([]);
      expect(s.transcript.usage).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0, images: 0 });
      expect(s.transcript.status).toBe('idle');
      expect(s.confirmNew).toBe(false);
      expect(s.focusNonce).toBe(before.focusNonce + 1);
      expect(s.expanded).toBe(true); // the welcome screen lives in the conversation area
      expect(s.mode).toBe('guide');
      // a message sent afterwards goes to the (new) session as a plain task
      controller.send('second request');
      await tick();
      expect(session.sent.map((m) => m.text)).toEqual(['second request']);
    });

    it('running task: asks first, stops nothing until the user agrees', async () => {
      const { controller, session, shell } = await setup();
      session.emit({ type: 'user-message', id: 'u1', text: 'long task', via: 'text' }, { type: 'status', status: 'acting' });
      await controller.newConversation();
      expect(controller.store.getState().confirmNew).toBe(true);
      expect(session.stopped).toBe(0);
      expect(session.newConversations).toEqual([]);
      expect(shell.calls).not.toContain('restoreFocus');
      expect(controller.store.getState().transcript.items).toHaveLength(1);
      // Cancel: the task keeps running, the transcript stays, the keyboard focus goes back to the app it works in
      controller.cancelNewConversation();
      expect(shell.calls).toContain('restoreFocus');
      expect(controller.store.getState().confirmNew).toBe(false);
      expect(session.stopped).toBe(0);
      expect(controller.store.getState().transcript.items).toHaveLength(1);
      // Ask again, then agree: the task is stopped, then the conversation is reset
      await controller.newConversation();
      await controller.confirmNewConversation();
      expect(session.stopped).toBe(1);
      expect(session.newConversations).toHaveLength(1);
      expect(controller.store.getState().transcript.items).toEqual([]);
      expect(controller.store.getState().confirmNew).toBe(false);
    });

    it('a paused task, a pending question or a pending confirmation count as running', async () => {
      for (const status of ['paused', 'awaiting-user', 'awaiting-confirmation'] as const) {
        const { controller, session } = await setup();
        session.emit({ type: 'user-message', id: 'u1', text: 'task', via: 'text' }, { type: 'status', status });
        await controller.newConversation();
        expect(controller.store.getState().confirmNew, status).toBe(true);
        expect(session.newConversations, status).toEqual([]);
      }
    });

    it('a pending question card and confirmation card do not survive into the new conversation', async () => {
      const { controller, session } = await setup();
      const call = { id: 'c1', name: 'click', input: {}, summary: 'Click Send', sensitive: { kind: 'send-message', reason: 'Sends an email' } };
      session.emit(
        { type: 'user-message', id: 'u1', text: 'task', via: 'text' },
        { type: 'status', status: 'awaiting-user' },
        { type: 'question', id: 'q1', text: 'Which one?' },
        { type: 'status', status: 'awaiting-confirmation' },
        { type: 'confirmation-request', id: 'c1', call },
      );
      expect(controller.store.getState().transcript.items.map((i) => i.kind)).toEqual(['user', 'question', 'confirmation']);
      await controller.newConversation();
      await controller.confirmNewConversation();
      expect(controller.store.getState().transcript.items).toEqual([]);
      expect(controller.store.getState().transcript.status).toBe('idle');
    });

    it('the question disappears by itself when the task ends while the panel asks', async () => {
      const { controller, session } = await setup();
      session.emit({ type: 'user-message', id: 'u1', text: 'task', via: 'text' }, { type: 'status', status: 'acting' });
      await controller.newConversation();
      expect(controller.store.getState().confirmNew).toBe(true);
      session.emit({ type: 'status', status: 'idle' });
      expect(controller.store.getState().confirmNew).toBe(false);
      await controller.confirmNewConversation(); // nothing to confirm any more
      expect(session.newConversations).toEqual([]);
    });

    it('confirmNewConversation without a question does nothing', async () => {
      const { controller, session } = await setup();
      await controller.confirmNewConversation();
      expect(session.newConversations).toEqual([]);
    });

    it('is refused, with an explanation, while the voice conversation mode is on', async () => {
      const { controller, session, voice } = await setup({ voice: true }, SPEECH_ROLES);
      talk(session);
      await controller.toggleListening();
      expect(controller.store.getState().voice.conversation).toBe(true);
      await controller.newConversation();
      const s = controller.store.getState();
      expect(s.notice).toMatch(/voice conversation/i);
      expect(s.transcript.items.length).toBeGreaterThan(0);
      expect(s.confirmNew).toBe(false);
      expect(session.newConversations).toEqual([]);
      expect(voice!.calls).not.toContain('stopConversation');
      expect(voice!.conversation).toBe(true);
      // once the user leaves the voice mode it works
      await voice!.stopConversation();
      await controller.newConversation();
      expect(session.newConversations).toHaveLength(1);
    });

    it('`opendive --new` (shortcut id newConversation) starts a new conversation', async () => {
      const { controller, session } = await setup();
      talk(session);
      controller.handleShortcut('newConversation', 'pressed');
      await tick();
      expect(session.newConversations).toHaveLength(1);
      expect(controller.store.getState().transcript.items).toEqual([]);
    });

    it('a notice shown before does not follow the user into the new conversation', async () => {
      const { controller, session } = await setup();
      talk(session);
      session.emit({ type: 'error', message: 'boom', recoverable: true });
      await controller.newConversation();
      expect(controller.store.getState().transcript.items.some((i) => i.kind === 'error')).toBe(false);
      expect(controller.store.getState().notice).toBeNull();
    });
  });
});
