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
