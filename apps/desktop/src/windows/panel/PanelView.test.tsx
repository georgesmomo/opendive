import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, beforeEach } from 'vitest';
import '@/i18n';
import i18n from '@/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { setSettingsStoreForTests } from '@/settings/store';
import { createFakeRuntime, createFakeShell, createTestSettings, makeSkill } from '@/test/fakes';
import { PanelContext } from './context';
import { createPanelController, type PanelController } from './controller';
import { PanelView } from './PanelView';

const call = (over = {}) => ({ id: 't1', name: 'click', input: { element: 1 }, summary: 'Click “Send” button', targetLabels: { target: 'Send' }, ...over });

async function mount(opts: Parameters<typeof createFakeRuntime>[0] = {}, patch = {}) {
  await i18n.changeLanguage('en');
  const fr = createFakeRuntime(opts);
  const shell = createFakeShell();
  const settings = createTestSettings(patch);
  setSettingsStoreForTests(settings);
  const controller: PanelController = createPanelController({ runtime: fr.runtime, settings, shell });
  controller.setExpanded(true);
  await controller.start();
  const utils = render(
    <TooltipProvider>
      <PanelContext.Provider value={controller}>
        <PanelView shell={shell} />
      </PanelContext.Provider>
    </TooltipProvider>,
  );
  return { ...fr, shell, settings, controller, ...utils, emit: (...e: Parameters<typeof fr.session.emit>) => act(() => fr.session.emit(...e)) };
}

beforeEach(() => setSettingsStoreForTests(null));

describe('transcript rendering', () => {
  it('renders user, streaming and final assistant text', async () => {
    const { emit } = await mount();
    await emit({ type: 'user-message', id: 'u1', text: 'Reply to Sarah', via: 'text' });
    await emit({ type: 'assistant-delta', id: 'a1', delta: 'Opening ' });
    expect(screen.getByTestId('user-message')).toHaveTextContent('Reply to Sarah');
    expect(screen.getByTestId('assistant-message')).toHaveTextContent('Opening');
    await emit({ type: 'assistant-message', id: 'a1', text: 'Opening the mail app.' });
    expect(screen.getByTestId('assistant-message')).toHaveTextContent('Opening the mail app.');
  });

  it('renders tool chips with state and expandable input', async () => {
    const { emit } = await mount();
    await emit({ type: 'tool-call', call: call() });
    expect(screen.getByTestId('tool-chip')).toHaveAttribute('data-state', 'running');
    await emit({ type: 'tool-result', id: 't1', ok: false, summary: 'Element not found' });
    const chip = screen.getByTestId('tool-chip');
    expect(chip).toHaveAttribute('data-state', 'failed');
    expect(chip).toHaveTextContent('Click “Send”');
    await userEvent.click(within(chip).getByRole('button'));
    expect(chip).toHaveTextContent('"element": 1');
    expect(chip).toHaveTextContent('Element not found');
  });

  it('renders frame notes, skill activation and the usage / done lines', async () => {
    const { emit } = await mount();
    await emit(
      { type: 'skill-activated', skillId: 'draft-email', name: 'Draft an email reply' },
      { type: 'frame', frameId: 'f1', reason: 'initial', width: 1280, height: 720, bytes: 86016 },
      { type: 'usage', usage: { role: 'orchestrator', providerId: 'p', model: 'm', inputTokens: 9400, outputTokens: 620, costUsd: 0.0281 } },
      { type: 'done', summary: 'Replied to Sarah', steps: 4, durationMs: 18400 },
    );
    expect(screen.getByTestId('skill-note')).toHaveTextContent('Skill: Draft an email reply');
    expect(screen.getByTestId('frame-note')).toHaveTextContent('1280×720');
    expect(screen.getByTestId('done-note')).toHaveTextContent('Replied to Sarah');
    expect(screen.getByTestId('done-note')).toHaveTextContent('4 steps · 18s');
    expect(screen.getByTestId('usage-line')).toHaveTextContent('1 model call · 9.4K in · 620 out · $0.03');
  });

  it('shows the status with its detail, and the active skill chip while running', async () => {
    const { emit } = await mount();
    await emit({ type: 'skill-activated', skillId: 'x', name: 'My skill' }, { type: 'status', status: 'acting', detail: 'Click “Send”' });
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('data-status', 'acting');
    expect(status).toHaveTextContent('Acting · Click “Send”');
    expect(screen.getByTestId('skill-chip')).toHaveTextContent('My skill');
    expect(screen.getByTestId('stop-button')).toBeInTheDocument();
  });

  it('shows a blocked card and a recoverable error card with Retry', async () => {
    const { emit, session, controller } = await mount();
    await emit({ type: 'user-message', id: 'u', text: 'go', via: 'text' }, { type: 'blocked', reason: 'Banking apps are blocked' }, { type: 'error', message: 'Rate limited', recoverable: true });
    expect(screen.getByTestId('blocked-card')).toHaveTextContent('Banking apps are blocked');
    expect(screen.getByTestId('error-card')).toHaveTextContent('Rate limited');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(session.sent.at(-1)?.text).toBe('go');
    expect(controller).toBeTruthy();
  });

  it('does not offer Retry for a non-recoverable error', async () => {
    const { emit } = await mount();
    await emit({ type: 'error', message: 'Invalid API key', recoverable: false });
    expect(screen.getByTestId('error-card')).not.toHaveTextContent(/try again/i);
  });
});

describe('autonomy control', () => {
  it('the pill shows the level; supervised and semi apply at once', async () => {
    const { settings, shell } = await mount();
    const pill = screen.getByTestId('autonomy-pill');
    expect(pill).toHaveAttribute('data-level', 'semi');
    expect(pill).toHaveTextContent('Semi-auto');
    await userEvent.click(pill);
    const sheet = screen.getByTestId('autonomy-sheet');
    await userEvent.click(within(sheet).getByRole('radio', { name: /^Supervised/ }));
    expect(settings.getState().settings.safety).toMatchObject({ autonomy: 'supervised', confirm: 'always' });
    expect(screen.queryByTestId('autonomy-sheet')).toBeNull();
    expect(screen.getByTestId('autonomy-pill')).toHaveAttribute('data-level', 'supervised');
    expect(screen.queryByTestId('autopilot-badge')).toBeNull();
    expect(shell.trayStates.at(-1)).toMatchObject({ autonomy: 'supervised' });
  });

  it('full autopilot: warning the first time, deliberate confirmation, scope, then the header badge', async () => {
    const { settings } = await mount();
    await userEvent.click(screen.getByTestId('autonomy-pill'));
    await userEvent.click(within(screen.getByTestId('autonomy-sheet')).getByRole('radio', { name: /^Full autopilot/ }));
    // nothing changed yet
    expect(settings.getState().settings.safety.autonomy).toBe('semi');
    expect(screen.getByTestId('autopilot-warning')).toHaveTextContent('delete or overwrite files');
    const confirm = screen.getByTestId('autopilot-confirm');
    expect(confirm).toBeDisabled();
    // the default focus is Cancel, never the confirmation
    expect(document.activeElement).toBe(screen.getByTestId('autopilot-cancel'));
    await userEvent.click(screen.getByRole('radio', { name: 'This conversation' }));
    await userEvent.click(screen.getByTestId('autopilot-understand'));
    await userEvent.click(confirm);
    const s = settings.getState().settings.safety;
    expect(s).toMatchObject({ autonomy: 'full', confirm: 'never', fullAutopilot: { acknowledged: true, scope: 'conversation' } });
    expect(s.fullAutopilot?.since).toBeGreaterThan(0);
    expect(screen.getByTestId('autopilot-badge')).toHaveTextContent('Full autopilot');
    expect(screen.getByTestId('panel-card')).toHaveAttribute('data-autonomy', 'full');
  });

  it('the second time: no long warning, still a deliberate click', async () => {
    const { settings } = await mount({}, { safety: { fullAutopilot: { acknowledged: true, scope: 'task', autoReturnMinutes: 0, keepBlockList: true, questions: 'decide' } } });
    await userEvent.click(screen.getByTestId('autonomy-pill'));
    await userEvent.click(within(screen.getByTestId('autonomy-sheet')).getByRole('radio', { name: /^Full autopilot/ }));
    expect(screen.queryByTestId('autopilot-warning')).toBeNull();
    expect(screen.getByTestId('autopilot-confirm')).toBeEnabled();
    await userEvent.click(screen.getByTestId('autopilot-confirm'));
    expect(settings.getState().settings.safety.autonomy).toBe('full');
  });

  it('full autopilot ending by itself (task scope) goes back to semi-autopilot and says so', async () => {
    const { settings, emit } = await mount({}, { safety: { autonomy: 'full', confirm: 'never', fullAutopilot: { acknowledged: true, scope: 'task', autoReturnMinutes: 0, keepBlockList: true, questions: 'decide', since: 1 } } });
    expect(screen.getByTestId('autopilot-badge')).toBeInTheDocument();
    await emit({ type: 'autonomy', level: 'semi', user: 'semi', source: 'user', reason: 'task-ended' });
    expect(settings.getState().settings.safety.autonomy).toBe('semi');
    expect(screen.queryByTestId('autopilot-badge')).toBeNull();
    expect(screen.getByTestId('notice')).toHaveTextContent('back to semi-autopilot');
  });

  it('the done card says which level the task ran at', async () => {
    const { emit } = await mount();
    await emit({ type: 'done', summary: 'Listed.', steps: 2, durationMs: 1200, autonomy: 'full' });
    expect(screen.getByTestId('done-autonomy')).toHaveTextContent('Ran in Full autopilot');
  });

  it('opendive --autonomy full (CLI) opens the confirmation, it never turns on by itself', async () => {
    const { settings, controller } = await mount();
    act(() => controller.handleShortcut('autonomyFull', 'pressed'));
    expect(screen.getByTestId('autopilot-enable')).toBeInTheDocument();
    expect(settings.getState().settings.safety.autonomy).toBe('semi');
    act(() => controller.handleShortcut('autonomySupervised', 'pressed'));
    expect(settings.getState().settings.safety.autonomy).toBe('supervised');
  });
});

describe('interruption cards', () => {
  const pendingConfirm = [
    { type: 'status', status: 'awaiting-confirmation' },
    { type: 'confirmation-request', id: 'c1', call: call({ id: 'c1', summary: 'Send the email', sensitive: { kind: 'send-message', reason: 'Sends a message to Sarah' } }) },
  ] as const;

  it('Approve button confirms', async () => {
    const { emit, session } = await mount();
    await emit(...pendingConfirm);
    const card = screen.getByTestId('confirmation-card');
    expect(card).toHaveTextContent('Click “Send”');
    // the kind, in the UI language (the core's reason text is English)
    expect(card).toHaveTextContent('Sensitive action: sends a message');
    await userEvent.click(within(card).getByRole('button', { name: /approve/i }));
    expect(session.confirmations).toEqual([['c1', true]]);
    expect(screen.queryByTestId('confirmation-card')).toBeNull();
    expect(screen.getByTestId('confirmation-done')).toHaveTextContent('Approved: Click “Send”');
  });

  it('Deny button denies', async () => {
    const { emit, session } = await mount();
    await emit(...pendingConfirm);
    await userEvent.click(within(screen.getByTestId('confirmation-card')).getByRole('button', { name: /deny/i }));
    expect(session.confirmations).toEqual([['c1', false]]);
  });

  it('one card per command: the whole command, where, why, and the four answers', async () => {
    const { emit, session, settings } = await mount();
    await emit(
      { type: 'status', status: 'awaiting-confirmation' },
      {
        type: 'confirmation-request', id: 'c1', key: 'delete', canAlwaysAllow: true, autonomy: 'semi',
        call: call({ id: 'c1', name: 'press_key', input: { combo: 'Enter' }, summary: 'Press Enter', commandLine: 'rm -rf ~/scratch', app: 'gnome-terminal', sensitive: { kind: 'delete', reason: 'runs rm' } }),
      },
    );
    const card = screen.getByTestId('confirmation-card');
    expect(within(card).getByTestId('confirmation-command')).toHaveTextContent('rm -rf ~/scratch');
    expect(card).toHaveTextContent('Run this command');
    expect(card).toHaveTextContent('in gnome-terminal');
    expect(card).toHaveTextContent('Sensitive action: deletes or overwrites something');
    await userEvent.click(within(card).getByRole('button', { name: 'Always allow this kind' }));
    expect(session.confirmations).toEqual([['c1', true]]);
    expect(session.confirmScopes).toEqual(['always']);
    expect(settings.getState().settings.safety.alwaysAllow).toEqual(['delete']);
    expect(screen.getByTestId('confirmation-done')).toHaveTextContent('Always allowed:');
  });

  it('"Allow for this task" answers with the task scope; payment offers no "always"', async () => {
    const { emit, session, settings } = await mount();
    await emit(
      { type: 'status', status: 'awaiting-confirmation' },
      { type: 'confirmation-request', id: 'c1', key: 'payment', canAlwaysAllow: false, call: call({ id: 'c1', sensitive: { kind: 'payment', reason: 'x' } }) },
    );
    const card = screen.getByTestId('confirmation-card');
    expect(within(card).queryByRole('button', { name: 'Always allow this kind' })).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Allow for this task' }));
    expect(session.confirmScopes).toEqual(['task']);
    expect(settings.getState().settings.safety.alwaysAllow).toEqual([]);
  });

  it('Y and N keys answer the pending confirmation', async () => {
    const { emit, session } = await mount();
    await emit(...pendingConfirm);
    screen.getByRole('button', { name: /approve/i }).blur();
    await userEvent.keyboard('y');
    expect(session.confirmations).toEqual([['c1', true]]);
    await emit({ type: 'confirmation-request', id: 'c2', call: call({ id: 'c2' }) });
    await userEvent.keyboard('n');
    expect(session.confirmations[1]).toEqual(['c2', false]);
  });

  it('Y typed in the composer is text, not an approval', async () => {
    const { emit, session } = await mount();
    await emit(...pendingConfirm);
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.type(input, 'yes');
    expect(session.confirmations).toEqual([]);
    expect(input).toHaveValue('yes');
  });

  it('question with choices: clicking a choice answers; free text works too', async () => {
    const { emit, session } = await mount();
    await emit({ type: 'status', status: 'awaiting-user' }, { type: 'question', id: 'q1', text: 'Which Thursday slot?', choices: ['10:00', '15:00'] });
    const card = screen.getByTestId('question-card');
    expect(card).toHaveTextContent('Which Thursday slot?');
    await userEvent.click(within(card).getByRole('button', { name: '15:00' }));
    expect(session.answers).toEqual([['q1', '15:00']]);
    expect(screen.getByTestId('question-done')).toHaveTextContent('15:00');

    await emit({ type: 'status', status: 'awaiting-user' }, { type: 'question', id: 'q2', text: 'Subject?' });
    await userEvent.type(screen.getByRole('textbox', { name: /your answer/i }), 'Q3 review{enter}');
    expect(session.answers[1]).toEqual(['q2', 'Q3 review']);
  });

  it('takeover card: Resume and Stop', async () => {
    const { emit, session } = await mount();
    await emit({ type: 'status', status: 'acting' }, { type: 'takeover', by: 'mouse' }, { type: 'status', status: 'paused' });
    const card = screen.getByTestId('takeover-card');
    expect(card).toHaveTextContent('Paused: you took control');
    await userEvent.click(within(card).getByRole('button', { name: /resume/i }));
    await new Promise((r) => setTimeout(r, 0)); // focus is handed back to the target app first
    expect(session.resumed).toBe(1);
    await userEvent.click(within(card).getByRole('button', { name: /^stop$/i }));
    expect(session.stopped).toBe(1);
  });
});

describe('composer', () => {
  it('keys typed right after clicking a header button land in the composer, not on the button', async () => {
    await mount();
    const button = screen.getByRole('button', { name: 'Hide conversation' });
    await userEvent.click(button);
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard('hello');
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    expect(input).toHaveValue('hello');
    expect(document.activeElement).toBe(input);
  });

  it('a request typed (with Enter) while the panel was booting is sent once the composer is up', async () => {
    window.__odEarlyKeys = { text: 'open the editor\n', on: true };
    const { session } = await mount();
    await waitFor(() => expect(session.sent).toEqual([{ text: 'open the editor', opts: { via: 'text' } }]));
    expect(screen.getByRole('textbox', { name: /message to opendive/i })).toHaveValue('');
    delete window.__odEarlyKeys;
  });

  it('Enter sends, Shift+Enter inserts a newline', async () => {
    const { session } = await mount();
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.type(input, 'line one{Shift>}{Enter}{/Shift}line two');
    expect(input).toHaveValue('line one\nline two');
    await userEvent.keyboard('{Enter}');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(session.sent).toEqual([{ text: 'line one\nline two', opts: { via: 'text' } }]);
    expect(input).toHaveValue('');
  });

  it('typing / lists skills with param hints; Tab accepts; the hint follows', async () => {
    const email = makeSkill({ id: 'draft-email', triggers: ['/email'], params: [{ name: 'intent', required: true }, { name: 'tone', required: false }] });
    await mount({ skills: [email, makeSkill({ id: 'rename-files' })] });
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.type(input, '/em');
    const list = screen.getByRole('listbox');
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    expect(list).toHaveTextContent('/email');
    expect(list).toHaveTextContent('intent*');
    await userEvent.keyboard('{Tab}');
    expect(input).toHaveValue('/email ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('param-hint')).toHaveTextContent('<intent>');
    expect(screen.getByTestId('param-hint')).toHaveTextContent('[tone]');
  });

  it('Enter on an open suggestion list accepts the suggestion instead of sending', async () => {
    const { session } = await mount({ skills: [makeSkill({ id: 'rename-files' })] });
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.type(input, '/ren{Enter}');
    expect(input).toHaveValue('/rename-files ');
    expect(session.sent).toHaveLength(0);
  });

  it('Enter on a fully typed /command sends it (no second Enter needed)', async () => {
    const { session } = await mount({ skills: [makeSkill({ id: 'rename-files' })] });
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.type(input, '/rename-files{Enter}');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(session.sent.map((s) => s.text)).toEqual(['/rename-files']);
  });

  it('ArrowUp recalls previous messages', async () => {
    const { emit } = await mount();
    await emit({ type: 'user-message', id: 'u1', text: 'first', via: 'text' }, { type: 'user-message', id: 'u2', text: 'second', via: 'text' });
    const input = screen.getByRole('textbox', { name: /message to opendive/i });
    await userEvent.click(input);
    await userEvent.keyboard('{ArrowUp}');
    expect(input).toHaveValue('second');
    await userEvent.keyboard('{Home}{ArrowUp}');
    expect(input).toHaveValue('first');
    await userEvent.keyboard('{End}{ArrowDown}{ArrowDown}');
    expect(input).toHaveValue('');
  });

  it('mode switcher changes the session mode', async () => {
    const { session } = await mount();
    await userEvent.click(screen.getByRole('radio', { name: 'Guide' }));
    expect(session.mode).toBe('guide');
    expect(screen.getByRole('radio', { name: 'Guide' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Ask' }));
    expect(session.mode).toBe('ask');
  });

  it('shows the capture vs video badge', async () => {
    const { settings } = await mount();
    expect(screen.getByTestId('capture-badge')).toHaveAttribute('data-capture', 'capture');
    await act(async () => settings.getState().update({ capture: { mode: 'video' } }));
    expect(screen.getByTestId('capture-badge')).toHaveAttribute('data-capture', 'video');
  });

  it('mic button is a toggle in push-to-talk mode (click = start, click = stop)', async () => {
    const { voice } = await mount({ voice: true });
    const mic = screen.getByTestId('mic-button');
    await act(async () => {
      mic.click();
    });
    expect(voice!.calls).toContain('pttDown');
    expect(voice!.calls).not.toContain('pttUp');
    await act(async () => {
      voice!.emit({ type: 'state', state: 'listening' });
    });
    await act(async () => {
      mic.click();
    });
    expect(voice!.calls).toEqual(expect.arrayContaining(['pttDown', 'pttUp']));
  });
});

describe('first run', () => {
  it('shows the setup banner when no model is configured; Set up opens get-started', async () => {
    const { shell } = await mount({}, { roles: { orchestrator: null } });
    expect(screen.getByTestId('setup-banner')).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId('setup-banner')).getByRole('button', { name: /set up/i }));
    expect(shell.calls).toContain('settings:get-started');
  });

  it('has no banner once a model is configured', async () => {
    await mount();
    expect(screen.queryByTestId('setup-banner')).toBeNull();
  });
});

describe('new conversation control', () => {
  it('the header button resets an idle conversation and the welcome screen comes back', async () => {
    const { emit, session } = await mount();
    await emit({ type: 'user-message', id: 'u1', text: 'Reply to Sarah', via: 'text' }, { type: 'status', status: 'thinking' }, { type: 'done', summary: 'ok', steps: 1, durationMs: 10 }, { type: 'status', status: 'idle' });
    expect(screen.getByTestId('user-message')).toBeInTheDocument();
    expect(screen.queryByTestId('transcript-empty')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(session.newConversations).toEqual(['idle']);
    expect(screen.queryByTestId('user-message')).toBeNull();
    expect(screen.getByTestId('transcript-empty')).toBeInTheDocument();
  });

  it('Ctrl+N does the same, also while typing in the composer', async () => {
    const { emit, session } = await mount();
    await emit({ type: 'user-message', id: 'u1', text: 'Reply to Sarah', via: 'text' }, { type: 'status', status: 'idle' });
    await userEvent.click(screen.getByRole('textbox', { name: /message/i }));
    await userEvent.keyboard('{Control>}n{/Control}');
    expect(session.newConversations).toHaveLength(1);
    expect(screen.getByTestId('transcript-empty')).toBeInTheDocument();
  });

  it('while a task runs the panel asks; Cancel (or Escape) keeps everything, Stop and start resets', async () => {
    const { emit, session } = await mount();
    await emit({ type: 'user-message', id: 'u1', text: 'Long task', via: 'text' }, { type: 'status', status: 'acting' });
    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    const card = screen.getByTestId('new-conversation-confirm');
    expect(card).toHaveTextContent('A task is running');
    expect(session.stopped).toBe(0);
    await userEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('new-conversation-confirm')).toBeNull();
    expect(screen.getByTestId('user-message')).toBeInTheDocument();
    // Escape also cancels
    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(screen.getByTestId('new-conversation-confirm')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('new-conversation-confirm')).toBeNull();
    expect(session.stopped).toBe(0);
    // agree
    await userEvent.keyboard('{Control>}n{/Control}');
    await userEvent.click(within(screen.getByTestId('new-conversation-confirm')).getByRole('button', { name: 'Stop and start' }));
    expect(session.stopped).toBe(1);
    expect(session.newConversations).toHaveLength(1);
    expect(screen.getByTestId('transcript-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('new-conversation-confirm')).toBeNull();
  });

  it('the French UI names the button and the answers in French', async () => {
    await i18n.changeLanguage('fr');
    const { unmount } = await mount();
    await i18n.changeLanguage('fr');
    expect(await screen.findByRole('button', { name: 'Nouvelle conversation' })).toBeInTheDocument();
    unmount();
    await i18n.changeLanguage('en');
  });

  it('is unavailable (aria-disabled, with the reason) during the voice conversation', async () => {
    const { voice } = await mount({ voice: true }, { roles: { orchestrator: { providerId: 'p', model: 'm' }, stt: { providerId: 'openai', model: 'whisper-1' }, tts: { providerId: 'openai', model: 'tts-1' } } });
    await act(async () => {
      await voice!.startConversation();
    });
    const button = screen.getByRole('button', { name: 'New conversation' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(screen.getByTestId('notice')).toHaveTextContent('Leave the voice conversation first');
  });
});

describe('window sizing', () => {
  it('asks the shell for the expanded size', async () => {
    const { shell } = await mount();
    expect(shell.resizes.at(-1)).toEqual([440, 660]);
  });
});
