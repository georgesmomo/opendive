import { describe, expect, it } from 'vitest';
import { toolSchemas, type ToolCallInfo } from '@opendive/core';
import i18n from '@/i18n';
import { buildStepSentence, STEP_TOOLS, type StepState } from './step-sentence';

const NB = ' ';
const en = i18n.getFixedT('en', 'panel');
const fr = i18n.getFixedT('fr', 'panel');

const call = (name: string, input: Record<string, unknown> = {}, targetLabels: ToolCallInfo['targetLabels'] = {}, summary = `core summary of ${name}`): ToolCallInfo => ({
  id: 't1', name, input, summary, targetLabels,
});
const sentence = (lang: 'en' | 'fr', c: ToolCallInfo, state: StepState = 'running') => buildStepSentence(lang === 'en' ? en : fr, c, state, lang);

describe('step sentences (English)', () => {
  it('uses the imperative while running and the past tense once done', () => {
    const c = call('click', { element: 3 }, { target: 'Reply' }, 'Click “Reply” button');
    expect(sentence('en', c, 'running')).toBe('Click “Reply”');
    expect(sentence('en', c, 'ok')).toBe('Clicked “Reply”');
    expect(sentence('en', c, 'failed')).toBe('Click “Reply”');
  });

  it('covers click variants, modifiers and targets without a name', () => {
    expect(sentence('en', call('click', { element: 3, count: 2 }, { target: 'Open' }), 'ok')).toBe('Double-clicked “Open”');
    expect(sentence('en', call('click', { x: 480.4, y: 294, button: 'right' }))).toBe('Right-click (480, 294)');
    expect(sentence('en', call('click', { element: 5, button: 'middle' }))).toBe('Middle-click element #5');
    expect(sentence('en', call('click', { element: 5, count: 3 }), 'ok')).toBe('Triple-clicked element #5');
    expect(sentence('en', call('click', { x: 1, y: 2, modifiers: ['ctrl', 'shift'] }))).toBe('Ctrl+Shift+Click (1, 2)');
    expect(sentence('en', call('click', {}))).toBe('Click the current position');
  });

  it('types, presses keys and scrolls', () => {
    expect(sentence('en', call('type_text', { text: 'Hi Sarah' }), 'ok')).toBe('Typed “Hi Sarah”');
    expect(sentence('en', call('type_text', { text: 'x'.repeat(80) }))).toBe(`Type “${'x'.repeat(39)}…”`);
    expect(sentence('en', call('type_text', { text: 'hello', element: 2 }, { target: 'Subject' }))).toBe('Type “hello” into “Subject”');
    expect(sentence('en', call('press_key', { combo: 'Enter' }), 'ok')).toBe('Pressed Enter');
    expect(sentence('en', call('press_key', { combo: 'ctrl+s' }))).toBe('Press Ctrl+S');
    expect(sentence('en', call('scroll', { direction: 'down' }))).toBe('Scroll down');
    expect(sentence('en', call('scroll', { direction: 'up', element: 4 }, { target: 'Inbox' }), 'ok')).toBe('Scrolled up over “Inbox”');
  });

  it('drags, opens apps, waits and handles the clipboard, annotations, skills', () => {
    expect(sentence('en', call('drag', { from_element: 1, to_element: 2 }, { from: 'File', to: 'Trash' }))).toBe('Drag “File” to “Trash”');
    expect(sentence('en', call('drag', { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }), 'ok')).toBe('Dragged (1, 2) to (3, 4)');
    expect(sentence('en', call('move_mouse', { element: 1 }, { target: 'Menu' }))).toBe('Point at “Menu”');
    expect(sentence('en', call('open_app', { name: 'Firefox' }), 'ok')).toBe('Opened Firefox');
    expect(sentence('en', call('wait', { seconds: 2 }))).toBe('Wait 2 s');
    expect(sentence('en', call('wait', { seconds: 1.5, until_change: true }))).toBe('Wait up to 1.5 s for the screen to change');
    expect(sentence('en', call('write_clipboard', { text: 'abc' }))).toBe('Copy “abc” to the clipboard');
    expect(sentence('en', call('annotate', { items: [{}] }))).toBe('Show 1 annotation on screen');
    expect(sentence('en', call('annotate', { items: [{}, {}, {}] }), 'ok')).toBe('Showed 3 annotations on screen');
    expect(sentence('en', call('use_skill', { skill_id: 'draft-email' }))).toBe('Use skill “draft-email”');
    expect(sentence('en', call('screenshot'))).toBe('Look at the screen');
    expect(sentence('en', call('screenshot'), 'ok')).toBe('Looked at the screen');
    expect(sentence('en', call('done', { summary: 'x' }), 'ok')).toBe('Done');
  });
});

describe('step sentences (French)', () => {
  it('writes natural French from the structured step, whatever the state', () => {
    const reply = call('click', { element: 3 }, { target: 'Répondre' });
    expect(sentence('fr', reply, 'running')).toBe(`Clic sur «${NB}Répondre${NB}»`);
    expect(sentence('fr', reply, 'ok')).toBe(`Clic sur «${NB}Répondre${NB}»`);
    expect(sentence('fr', call('type_text', { text: 'Hi Sarah…' }), 'ok')).toBe(`Saisie de «${NB}Hi Sarah…${NB}»`);
    expect(sentence('fr', call('press_key', { combo: 'ctrl+s' }), 'ok')).toBe('Raccourci Ctrl+S');
    expect(sentence('fr', call('press_key', { combo: 'Enter' }))).toBe('Touche Entrée');
    expect(sentence('fr', call('scroll', { direction: 'down' }), 'ok')).toBe('Défilement vers le bas');
    expect(sentence('fr', call('open_app', { name: 'Firefox' }), 'ok')).toBe('Ouverture de Firefox');
    expect(sentence('fr', call('wait', { seconds: 2 }), 'ok')).toBe(`Attente de 2${NB}s`);
    expect(sentence('fr', call('done', { summary: 'x' }), 'ok')).toBe('Terminé');
  });

  it('covers the other variants', () => {
    expect(sentence('fr', call('click', { element: 3, count: 2 }, { target: 'Ouvrir' }))).toBe(`Double-clic sur «${NB}Ouvrir${NB}»`);
    expect(sentence('fr', call('click', { x: 10, y: 20, button: 'right' }))).toBe('Clic droit sur (10, 20)');
    expect(sentence('fr', call('click', { element: 7 }))).toBe(`Clic sur l’élément n°${NB}7`);
    expect(sentence('fr', call('click', { x: 1, y: 2, modifiers: ['ctrl'] }))).toBe('Ctrl+Clic sur (1, 2)');
    expect(sentence('fr', call('type_text', { text: 'salut', element: 2 }, { target: 'Objet' }))).toBe(`Saisie de «${NB}salut${NB}» dans «${NB}Objet${NB}»`);
    expect(sentence('fr', call('press_key', { combo: 'Escape' }))).toBe('Touche Échap');
    expect(sentence('fr', call('scroll', { direction: 'left', element: 4 }, { target: 'Liste' }))).toBe(`Défilement vers la gauche sur «${NB}Liste${NB}»`);
    expect(sentence('fr', call('drag', { from_element: 1, to_element: 2 }, { from: 'A', to: 'B' }))).toBe(`Glissement de «${NB}A${NB}» vers «${NB}B${NB}»`);
    expect(sentence('fr', call('annotate', { items: [{}] }))).toBe('Affichage de 1 annotation à l’écran');
    expect(sentence('fr', call('annotate', { items: [{}, {}] }))).toBe('Affichage de 2 annotations à l’écran');
    expect(sentence('fr', call('wait', { seconds: 5, until_change: true }))).toBe(`Attente d’un changement à l’écran (5${NB}s max)`);
    expect(sentence('fr', call('screenshot'))).toBe('Coup d’œil à l’écran');
    expect(sentence('fr', call('list_windows'))).toBe('Liste des fenêtres ouvertes');
  });
});

describe('step sentences: every tool of the agent', () => {
  const samples: Record<string, Record<string, unknown>> = {
    screenshot: {}, click: { element: 1 }, type_text: { text: 'a' }, press_key: { combo: 'Tab' }, scroll: { direction: 'down' },
    drag: { from_x: 1, from_y: 1, to_x: 2, to_y: 2 }, move_mouse: { x: 1, y: 1 }, open_app: { name: 'Text Editor' }, list_windows: {},
    focus_window: { window_id: 'w1' }, wait: { seconds: 1 }, read_clipboard: {}, write_clipboard: { text: 'a' }, annotate: { items: [{}] },
    clear_annotations: {}, ask_user: { question: 'Which file?' }, use_skill: { skill_id: 's' }, read_skill_resource: { path: 'a.md' }, done: { summary: 's' },
    read_page: { find: 'example.org' }, activate_item: { item: 3 }, open_url: { url: 'https://example.org' }, note: { text: 'n' },
  };

  it('STEP_TOOLS and the samples match the tools declared by the core', () => {
    const declared = Object.keys(toolSchemas).sort();
    expect([...STEP_TOOLS].sort()).toEqual(declared);
    expect(Object.keys(samples).sort()).toEqual(declared);
  });

  it.each(Object.keys(toolSchemas))('%s has a translated sentence in both languages and all states', (name) => {
    for (const lang of ['en', 'fr'] as const) {
      for (const state of ['running', 'ok', 'failed'] as const) {
        const s = sentence(lang, call(name, samples[name], { target: 'Cible' }), state);
        expect(s, `${lang}/${state}`).not.toMatch(/^step\.|core summary/);
        expect(s.trim()).not.toBe('');
      }
    }
    // French never falls back to the English core text.
    expect(sentence('fr', call(name, samples[name]), 'ok')).not.toBe(`core summary of ${name}`);
  });
});

describe('step sentences: fallbacks', () => {
  it('unknown tools show the core English text', () => {
    expect(sentence('fr', call('teleport', {}, {}, 'Teleport to Mars'), 'ok')).toBe('Teleport to Mars');
  });

  it('events recorded before `targetLabels` existed keep the core text (it carries the element names)', () => {
    const legacy: ToolCallInfo = { id: 't', name: 'click', input: { element: 3 }, summary: 'Click “Send” button' };
    expect(sentence('en', legacy, 'running')).toBe('Click “Send” button');
    expect(sentence('en', legacy, 'ok')).toBe('Clicked “Send”');
    expect(sentence('fr', legacy, 'ok')).toBe('Click “Send” button');
    // Coordinates carry no hidden name: those are translated even without `targetLabels`.
    const coords: ToolCallInfo = { id: 't', name: 'click', input: { x: 1, y: 2 }, summary: 'Click (1, 2)' };
    expect(sentence('fr', coords)).toBe('Clic sur (1, 2)');
  });

  it('survives a missing or odd input', () => {
    const c = { id: 't', name: 'type_text', input: undefined, summary: 's', targetLabels: {} } as ToolCallInfo;
    expect(sentence('en', c)).toBe('Type “”');
    expect(() => sentence('en', { ...c, name: 'press_key', input: null } as ToolCallInfo)).not.toThrow();
  });
});
