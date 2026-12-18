import { describe, expect, it } from 'vitest';
import { makeSkill } from '@/test/fakes';
import { applySuggestion, historyStep, paramHint, skillCommand, slashQuery, suggestSkills, userHistory } from './slash';

const email = makeSkill({
  id: 'draft-email',
  name: 'Draft an email reply',
  triggers: ['draft an email', '/email'],
  params: [
    { name: 'intent', required: true },
    { name: 'tone', required: false },
  ],
});
const notes = makeSkill({ id: 'meeting-notes', name: 'Meeting notes', description: 'Summarise a meeting' });
const off = makeSkill({ id: 'disabled-one', enabled: false });
const skills = [email, notes, off];

describe('slash autocomplete', () => {
  it('detects a command being typed', () => {
    expect(slashQuery('/em')).toBe('em');
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/email now')).toBeNull();
    expect(slashQuery('hello /em')).toBeNull();
  });

  it('uses the first slash trigger as the command, else the id', () => {
    expect(skillCommand(email)).toBe('/email');
    expect(skillCommand(notes)).toBe('/meeting-notes');
  });

  it('suggests enabled skills by command, id, name or description', () => {
    expect(suggestSkills('/em', skills).map((s) => s.command)).toEqual(['/email']);
    expect(suggestSkills('/meet', skills).map((s) => s.skill.id)).toEqual(['meeting-notes']);
    expect(suggestSkills('/summar', skills).map((s) => s.skill.id)).toEqual(['meeting-notes']);
    expect(suggestSkills('/', skills).map((s) => s.skill.id).sort()).toEqual(['draft-email', 'meeting-notes']);
    expect(suggestSkills('/disabled', skills)).toEqual([]);
    expect(suggestSkills('plain text', skills)).toEqual([]);
  });

  it('inserts the command followed by a space', () => {
    expect(applySuggestion(suggestSkills('/em', skills)[0]!)).toBe('/email ');
  });

  it('shows the parameters once the command is complete', () => {
    const hint = paramHint('/email ', skills);
    expect(hint?.params.map((p) => p.name)).toEqual(['intent', 'tone']);
    expect(paramHint('/email', skills)).toBeNull();
    expect(paramHint('/meeting-notes ', skills)).toBeNull(); // no params
    expect(paramHint('/nope ', skills)).toBeNull();
  });
});

describe('input history', () => {
  const h = ['one', 'two', 'three'];
  it('walks back with Up and forward with Down', () => {
    let r = historyStep(h, null, 'up');
    expect(r).toEqual({ index: 2, text: 'three' });
    r = historyStep(h, r.index, 'up');
    expect(r.text).toBe('two');
    r = historyStep(h, 0, 'up');
    expect(r).toEqual({ index: 0, text: 'one' });
    r = historyStep(h, 1, 'down');
    expect(r).toEqual({ index: 2, text: 'three' });
    r = historyStep(h, 2, 'down');
    expect(r).toEqual({ index: null, text: '' });
    expect(historyStep(h, null, 'down').text).toBeNull();
    expect(historyStep([], null, 'up').text).toBeNull();
  });

  it('derives the history from user messages without consecutive duplicates', () => {
    expect(userHistory([{ kind: 'user', text: 'a' }, { kind: 'assistant', text: 'x' }, { kind: 'user', text: 'a' }, { kind: 'user', text: 'b' }])).toEqual(['a', 'b']);
  });
});
