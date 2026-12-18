import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { exportSettings, defaultSettings } from '@opendive/core';

const files = vi.hoisted(() => ({
  saved: [] as Array<{ name: string; text: string }>,
  picked: null as null | { name: string; text: string },
}));
vi.mock('../lib/files', () => ({
  saveTextFile: async (name: string, text: string) => {
    files.saved.push({ name, text });
    return true;
  },
  pickTextFile: async () => files.picked,
  pickPath: async () => null,
}));

import { HistoryPage } from '../HistoryPage';
import { InstructionsPage } from '../InstructionsPage';
import { SkillsPage } from '../SkillsPage';
import { AboutPage } from '../AboutPage';
import { openai, setup } from './helpers';

const BUILTIN = `---
name: Built-in demo
description: Does a demo
triggers: ["demo"]
---
1. Do the demo.
`;

beforeEach(() => {
  files.saved = [];
  files.picked = null;
});

describe('Skills page', () => {
  it('create, edit, duplicate a built-in, toggle and delete round trip through the skills folder', async () => {
    const h = setup();
    h.platform.skillsFs.add('demo', BUILTIN, {}, 'builtin');
    h.show(<SkillsPage />);

    await screen.findByText('Built-in demo');
    expect(screen.getByText('built-in')).toBeInTheDocument();

    // create
    await h.user.click(screen.getByRole('button', { name: /new skill/i }));
    await h.user.type(await screen.findByLabelText('Name'), 'Weekly report');
    await h.user.type(screen.getByLabelText('Description'), 'Builds the report');
    await h.user.type(screen.getByLabelText('Triggers - Add'), 'weekly report{Enter}');
    await h.user.type(screen.getByLabelText('Instructions'), 'Open the CRM.');
    await h.user.click(screen.getByRole('button', { name: /add a parameter/i }));
    await h.user.type(screen.getByPlaceholderText('name'), 'week');
    await h.user.click(screen.getByRole('button', { name: /save skill/i }));

    await screen.findByText('Weekly report');
    const entry = h.platform.skillsFs.entries.get('weekly-report')!;
    expect(entry.skillMd).toContain('name: Weekly report');
    expect(entry.skillMd).toContain('weekly report');
    expect(entry.skillMd).toContain('- name: week');
    expect(entry.skillMd).toContain('Open the CRM.');

    // edit
    await h.user.click(screen.getByRole('button', { name: 'Edit Weekly report' }));
    const desc = await screen.findByLabelText('Description');
    await h.user.clear(desc);
    await h.user.type(desc, 'New description');
    await h.user.click(screen.getByRole('button', { name: /save skill/i }));
    await waitFor(() => expect(h.platform.skillsFs.entries.get('weekly-report')!.skillMd).toContain('description: New description'));

    // duplicate a built-in to customise it
    await h.user.click(screen.getByRole('button', { name: 'Duplicate Built-in demo to customise it' }));
    const name = await screen.findByLabelText('Name');
    expect(name).toHaveValue('Built-in demo (copy)');
    await h.user.click(screen.getByRole('button', { name: /save skill/i }));
    await waitFor(() => expect(h.platform.skillsFs.entries.has('built-in-demo-copy')).toBe(true));
    expect(h.platform.skillsFs.entries.get('built-in-demo-copy')!.source).toBe('user');
    expect(h.platform.skillsFs.entries.get('demo')!.source).toBe('builtin');

    // disable
    await h.user.click(screen.getByRole('switch', { name: 'Enable Weekly report' }));
    expect(h.settings().skills.disabled).toEqual(['weekly-report']);

    // delete
    await h.user.click(screen.getByRole('button', { name: 'Delete Weekly report' }));
    await h.user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(h.platform.skillsFs.entries.has('weekly-report')).toBe(false));
    expect(screen.queryByText('Weekly report')).toBeNull();
  });

  it('keeps the form and the raw SKILL.md in sync and shows parse warnings', async () => {
    const h = setup();
    h.show(<SkillsPage />);
    await h.user.click(await screen.findByRole('button', { name: /new skill/i }));
    await h.user.type(await screen.findByLabelText('Name'), 'Sync test');
    await h.user.click(screen.getByRole('tab', { name: 'SKILL.md' }));
    const raw = screen.getByRole('textbox', { name: 'SKILL.md' }) as HTMLTextAreaElement;
    expect(raw.value).toContain('name: Sync test');

    // edit the raw text: invalid autonomy yields a warning, name flows back to the form
    await h.user.clear(raw);
    await h.user.click(raw);
    await h.user.paste('---\nname: Raw name\ndescription: d\nautonomy: reckless\n---\nbody text\n');
    await screen.findByText(/autonomy: "reckless" is not one of/);
    await h.user.click(screen.getByRole('tab', { name: 'Form' }));
    expect(await screen.findByLabelText('Name')).toHaveValue('Raw name');
    expect(screen.getByLabelText('Instructions')).toHaveValue('body text');
  });

  it('imports through skillsFs.import after acknowledging the review notice', async () => {
    const h = setup();
    h.platform.skillsFs.import = async (src: string) => {
      h.platform.skillsFs.imports.push(src);
      h.platform.skillsFs.add('imported-one', '---\nname: Imported\ndescription: x\n---\nhi', {}, 'user');
      return ['imported-one'];
    };
    h.show(<SkillsPage />);
    await h.user.click(await screen.findByRole('button', { name: /^import$/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/instructions the agent will follow/i)).toBeInTheDocument();
    const go = within(dialog).getAllByRole('button', { name: /^import$/i }).at(-1)!;
    await h.user.type(within(dialog).getByLabelText('Folder, zip or URL'), 'https://example.com/skill.zip');
    expect(go).toBeDisabled();
    await h.user.click(within(dialog).getByRole('checkbox'));
    await h.user.click(go);
    await within(dialog).findByText(/Imported 1 skill: imported-one/);
    expect(h.platform.skillsFs.imports).toEqual(['https://example.com/skill.zip']);
    await h.user.click(within(dialog).getAllByRole('button', { name: /^close$/i })[0]!);
    await screen.findByText('Imported');
  });

  it('stores a per-skill hotkey in the settings', async () => {
    const h = setup();
    h.show(<SkillsPage />);
    await h.user.click(await screen.findByRole('button', { name: /new skill/i }));
    await h.user.type(await screen.findByLabelText('Name'), 'Hot');
    await h.user.click(screen.getByRole('button', { name: 'Hotkey' }));
    await h.user.keyboard('{Control>}{Alt>}h{/Alt}{/Control}');
    await h.user.click(screen.getByRole('button', { name: /save skill/i }));
    await waitFor(() => expect(h.settings().skills.hotkeys).toEqual({ hot: 'Ctrl+Alt+H' }));
    expect(h.platform.skillsFs.entries.get('hot')!.skillMd).toContain('hotkey: Ctrl+Alt+H');
  });
});

describe('Instructions page', () => {
  it('writes the text and appends examples', async () => {
    const h = setup();
    h.show(<InstructionsPage />);
    await h.user.type(screen.getByLabelText('Custom instructions'), 'Be brief.');
    expect(h.settings().instructions).toBe('Be brief.');
    await h.user.click(screen.getByRole('button', { name: /Add the example: Keep answers short/ }));
    expect(h.settings().instructions).toBe('Be brief.\nKeep answers short and skip the small talk.');
  });
});

describe('History page', () => {
  it('lists sessions with cost and filters the audit log', async () => {
    const h = setup();
    await h.platform.history.upsertSession({ id: 's1', startedAt: Date.now(), title: 'Open the calculator', mode: 'act', inputTokens: 1200, outputTokens: 80, costUsd: 0.0123 });
    await h.platform.history.upsertSession({ id: 's2', startedAt: Date.now() - 1000, title: 'Other task', mode: 'ask', inputTokens: 10, outputTokens: 5 });
    await h.platform.history.appendAudit({ at: Date.now(), sessionId: 's1', kind: 'tool-call', summary: 'click Calculator' });
    await h.platform.history.appendAudit({ at: Date.now(), sessionId: 's2', kind: 'error', summary: 'boom' });
    h.show(<HistoryPage />);
    await screen.findByText('Open the calculator');
    expect(screen.getByText('$0.012')).toBeInTheDocument();
    expect(screen.getByText('click Calculator')).toBeInTheDocument();
    await h.user.click(screen.getByRole('button', { name: 'Open the calculator' }));
    await waitFor(() => expect(screen.queryByText('boom')).toBeNull());
    expect(screen.getByText('click Calculator')).toBeInTheDocument();
  });

  it('clears the history after an in-page confirmation', async () => {
    const h = setup();
    await h.platform.history.upsertSession({ id: 's1', startedAt: Date.now(), title: 'T', mode: 'act', inputTokens: 1, outputTokens: 1 });
    h.show(<HistoryPage />);
    await screen.findByText('T');
    const confirm = vi.spyOn(window, 'confirm');
    await h.user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(h.platform.history.sessionsById.size).toBe(1);
    await h.user.click(screen.getByRole('button', { name: /yes, delete everything/i }));
    await waitFor(() => expect(h.platform.history.sessionsById.size).toBe(0));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('exports settings without secrets and imports an export back', async () => {
    const h = setup({ settings: () => ({ providers: [openai({ apiKeyRef: 'ref-1', headers: { Authorization: 'Bearer sk-live-aaaaaaaaaaaaaaaaaaaa' } })], instructions: 'orig' }) });
    h.show(<HistoryPage />);
    await h.user.click(screen.getByRole('button', { name: 'Export settings' }));
    await waitFor(() => expect(files.saved).toHaveLength(1));
    const exported = files.saved[0]!.text;
    expect(JSON.parse(exported).header.app).toBe('opendive');
    expect(exported).not.toContain('sk-live');

    const other = defaultSettings();
    other.instructions = 'imported text';
    files.picked = { name: 'x.json', text: exportSettings(other) };
    await h.user.click(screen.getByRole('button', { name: 'Import settings' }));
    await screen.findByText('Ready to import x.json');
    expect(h.settings().instructions).toBe('orig');
    await h.user.click(screen.getByRole('button', { name: /replace my settings/i }));
    expect(h.settings().instructions).toBe('imported text');
  });

  it('warns about an invalid import file and does not apply it blindly', async () => {
    const h = setup({ settings: () => ({ instructions: 'keep' }) });
    files.picked = { name: 'bad.json', text: '{nope' };
    h.show(<HistoryPage />);
    await h.user.click(screen.getByRole('button', { name: 'Import settings' }));
    await screen.findByText(/not valid JSON/);
    expect(h.settings().instructions).toBe('keep');
  });

  it('resets to defaults with a confirmation inside the page and removes stored keys', async () => {
    const h = setup({ settings: () => ({ providers: [openai({ apiKeyRef: 'k1' })], instructions: 'x', onboardingDone: true }) });
    h.platform.secretValues.set('k1', 'sk-x');
    h.show(<HistoryPage />);
    await h.user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(h.settings().instructions).toBe('x');
    await h.user.click(screen.getByRole('button', { name: /yes, reset/i }));
    await waitFor(() => expect(h.settings().instructions).toBe(''));
    expect(h.settings().providers).toEqual([]);
    expect(h.settings().onboardingDone).toBe(false);
    expect(h.platform.secretValues.size).toBe(0);
  });
});

describe('About page', () => {
  it('states no telemetry, the repo link and the non-affiliation', async () => {
    const h = setup();
    h.show(<AboutPage />);
    expect(screen.getByText(/no telemetry/i)).toBeInTheDocument();
    expect(screen.getByText(/not affiliated with, endorsed by or sponsored by OpenAI/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /source code on github/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('/fake/skills')).toBeInTheDocument());
  });
});
