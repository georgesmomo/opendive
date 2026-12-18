import { describe, expect, it } from 'vitest';
import { ProgressMonitor, sameState, signatureDistance, nudgeText } from '../../src/agent/progress';
import { describePageResult, foldText, parsePageItems } from '../../src/agent/page';
import { compactOldObservations, PRUNED_PAGE_TEXT, prunePageTexts } from '../../src/agent/context';
import { normaliseUrl } from '../../src/agent/session';
import { offeredTools, promptTexts, type LanguageModelV4CallOptions } from '../../src/testing/mock-llm';
import type { PageText } from '../../src/contracts/platform';
import type { ModelMessage } from 'ai';
import { act, setup } from './harness';

const grid = (cells: string) => `4x2:${cells}`;

describe('screen signatures', () => {
  it('measures the share of cells that really changed', () => {
    expect(signatureDistance(grid('00000000'), grid('00000000'))).toBe(0);
    expect(signatureDistance(grid('00000000'), grid('f0000000'))).toBe(1 / 8);
    expect(signatureDistance(grid('00000000'), 'other-shape')).toBe(1);
    // the native form: base64 luma bytes; a difference within the tolerance (noise) does not count
    const b64 = (bytes: number[]) => `2x1:${btoa(String.fromCharCode(...bytes))}`;
    expect(signatureDistance(b64([100, 100]), b64([105, 100]))).toBe(0);
    expect(signatureDistance(b64([100, 100]), b64([200, 100]))).toBe(0.5);
  });

  it('same state needs the same title when both are known', () => {
    expect(sameState({ signature: grid('aaaaaaaa'), title: 'p1' }, { signature: grid('aaaaaaaa'), title: 'p2' })).toBe(false);
    expect(sameState({ signature: grid('aaaaaaaa') }, { signature: grid('aaaaaaaa'), title: 'p2' })).toBe(true);
    expect(sameState({ signature: grid('aaaaaaaa') }, { signature: grid('aaaa0000') }, 0.02)).toBe(false);
  });
});

describe('ProgressMonitor', () => {
  it('catches a cycle of different actions that keeps bringing back the same screens', () => {
    const p = new ProgressMonitor({ nudgeAfter: 4, nudgeEvery: 2, finalAfter: 8 });
    const A = { signature: grid('00000000') }, B = { signature: grid('ffff0000') }, C = { signature: grid('0000ffff') };
    // first visit of three screens: progress
    for (const s of [A, B, C]) { expect(p.observe(s).novel).toBe(true); expect(p.step().level).toBe('ok'); }
    // scroll, ctrl+Home, find, Escape…: only screens already seen
    const verdicts: string[] = [];
    const cycle = [B, C, A, B, C, A, B, C];
    for (const s of cycle) { p.observe(s); verdicts.push(p.step().level); }
    expect(verdicts).toEqual(['ok', 'ok', 'ok', 'nudge', 'ok', 'nudge', 'ok', 'final']);
  });

  it('new information (a page text never read) is progress, the same text is not', () => {
    const p = new ProgressMonitor({ nudgeAfter: 2, finalAfter: 3 });
    p.observe({ signature: grid('00000000') });
    p.step();
    expect(p.info('page:1')).toBe(true);
    expect(p.step()).toMatchObject({ level: 'ok', stale: 0 });
    expect(p.info('page:1')).toBe(false);
    expect(p.step()).toMatchObject({ level: 'ok', stale: 1 });
    expect(p.step().level).toBe('nudge');
    p.resetStreak(); // the user said something
    expect(p.step()).toMatchObject({ level: 'ok', stale: 1 });
  });

  it('the nudge tells the model what to do instead', () => {
    expect(nudgeText({ stale: 6, revisits: 4 }, { readPage: true })).toMatch(/read_page[\s\S]*activate_item[\s\S]*done/);
    expect(nudgeText({ stale: 6, revisits: 0 }, { readPage: false })).toMatch(/Page_Down/);
  });
});

const PAGE: PageText = {
  app: 'firefox', title: 'randonnée lac - FindIt (page 1)', url: 'http://127.0.0.1:18961/search?q=x', document: true, truncated: false, nodes: 120, items: 3,
  text: [
    '# FindIt',
    'https://trailhub.example/lake [#1 link "Randonnée lac: trail (1)" → https://trailhub.example/lake]',
    'https://www.example-target.test/guides [#2 link "Randonnée Lac - complete guide" → https://www.example-target.test/guides]',
    'Previous page [#3 link "Next page" → /search?page=2]',
  ].join('\n'),
};
const wrap = (_label: string, body: string) => `<data>${body}</data>`;

describe('read_page formatting', () => {
  it('parses the numbered items', () => {
    const items = parsePageItems(PAGE.text);
    expect(items.get(2)).toEqual({ n: 2, role: 'link', label: 'Randonnée Lac - complete guide', url: 'https://www.example-target.test/guides' });
    expect(items.get(3)?.label).toBe('Next page');
  });

  it('find ignores case and accents and says plainly when the text is absent', () => {
    expect(foldText('Randonnée  LAC')).toBe('randonnee lac');
    const hit = describePageResult(PAGE, { find: 'EXAMPLE-target.test', wrap });
    expect(hit).toMatch(/^Page text \(find;/);
    expect(hit).toContain('1 line of 4 contain');
    expect(hit).toContain('L3: https://www.example-target.test/guides');
    const miss = describePageResult(PAGE, { find: 'absent.example', wrap });
    expect(miss).toContain('does not appear anywhere in the page text (4 lines read, the whole page)');
  });

  it('cuts long text and says how to read the rest; page words stay inside the data block', () => {
    const long = { ...PAGE, text: 'x'.repeat(20000) };
    const out = describePageResult(long, { maxChars: 1000, wrap });
    expect(out).toContain('Text cut at 1000 of 20000 characters');
    expect(out.split('<data>')[0]).not.toContain('randonnée'); // the title is page content
  });

  it('no document: an explicit "no page text" result, the window frame marked as such', () => {
    const frame = { ...PAGE, document: false, items: 2, text: '[#1 button "Minimise"] [#2 button "Close"] lac – Brave' };
    const out = describePageResult(frame, { wrap });
    expect(out).toMatch(/^Page text \(no document; 2 window controls\): NO PAGE TEXT/);
    expect(out).toContain('Window frame text:\n[#1 button "Minimise"]');
    expect(out.split('<data>')[0]).not.toContain('Brave');
    // find on such a window gives the same answer (there is nothing to search)
    expect(describePageResult(frame, { find: 'lac', wrap })).toContain('NO PAGE TEXT');
  });
});

describe('context pruning', () => {
  const pageMsg = (n: number): ModelMessage => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${n}`, toolName: 'read_page', output: { type: 'text', value: `Page text (${n} items):\nbody ${n}` } }] });
  const obs = (n: number): ModelMessage => ({ role: 'user', content: [{ type: 'text', text: `Observation (after-action) ${n}.` }, { type: 'text', text: 'Active window: …' }] });

  it('keeps the last page texts only', () => {
    const out = prunePageTexts([pageMsg(1), pageMsg(2), pageMsg(3)], 2);
    const values = out.map((m) => ((m.content as Array<{ output: { value: string } }>)[0]!.output.value));
    expect(values[0]).toBe(`Page text (1 items):\n${PRUNED_PAGE_TEXT}`);
    expect(values[1]).toBe('Page text (2 items):\nbody 2');
    expect(values[2]).toBe('Page text (3 items):\nbody 3');
  });

  it('old observations keep their first line only', () => {
    const out = compactOldObservations([obs(1), obs(2), obs(3)], 2);
    expect((out[0]!.content as unknown[]).length).toBe(1);
    expect((out[2]!.content as unknown[]).length).toBe(2);
  });
});

describe('open_url addresses', () => {
  it('normalises what can be opened and refuses the rest', () => {
    expect(normaliseUrl('example.org/a')).toBe('https://example.org/a');
    expect(normaliseUrl('127.0.0.1:18961/')).toBe('http://127.0.0.1:18961/');
    expect(normaliseUrl('https://x.test')).toBe('https://x.test');
    expect(normaliseUrl('javascript:alert(1)')).toBeNull();
    expect(normaliseUrl('two words')).toBeNull();
  });
});

describe('agent session: stagnation and page tools', () => {
  it('a loop of varying actions on an unchanging screen is nudged, then stopped with an honest final report', async () => {
    const prompts: LanguageModelV4CallOptions[] = [];
    const cycle = [
      { name: 'scroll', input: { direction: 'down', amount: 5, intent: 'see more' } },
      { name: 'scroll', input: { direction: 'down', amount: 4, intent: 'see more' } },
      { name: 'press_key', input: { combo: 'ctrl+Home', ...act } },
      { name: 'press_key', input: { combo: 'ctrl+f', ...act } },
      { name: 'press_key', input: { combo: 'Escape', ...act } },
      { name: 'scroll', input: { direction: 'down', amount: 6, intent: 'see more' } },
    ];
    const steps = Array.from({ length: 30 }, (_, i) => (call: LanguageModelV4CallOptions) => {
      prompts.push(call);
      // the final report call only offers `done`
      if (offeredTools(call).length === 1) return { toolCalls: [{ name: 'done', input: { summary: 'Not found on page 1; scrolling did not show more results.' } }] };
      return { toolCalls: [cycle[i % cycle.length]!] };
    });
    const h = setup({ steps, settings: { safety: { maxStepsPerTask: 50 } } });
    h.platform.desktop.actionsChangeScreen = false; // the page does not move, whatever the model does
    await h.session.send('find the position of example-target.test');
    const done = h.of('done').at(-1)!;
    expect(done.reason).toBe('stalled');
    expect(done.summary).toContain('Not found on page 1');
    // initial screen = progress at step 1, then 12 steps without anything new, then the report call
    expect(prompts.length).toBe(14);
    expect(offeredTools(prompts.at(-1)!)).toEqual(['done']);
    const all = prompts.map((p) => promptTexts(p).join('\n'));
    expect(all[2]).toContain('did NOT change the screen');
    expect(all[2]).toContain('The page did not scroll');
    expect(all.some((t) => t.includes('[OpenDive progress check]'))).toBe(true);
    expect(all.at(-1)).toContain('Stop working now');
    expect(h.platform.history.entries.filter((e) => e.kind === 'progress').length).toBeGreaterThanOrEqual(2);
  });

  it('read_page gives the whole page, activate_item follows a numbered link, notes reach the system prompt', async () => {
    const prompts: LanguageModelV4CallOptions[] = [];
    const rec = (s: object) => (call: LanguageModelV4CallOptions) => { prompts.push(call); return s; };
    const h = setup({
      steps: [
        rec({ toolCalls: [{ name: 'read_page', input: { find: 'example-target.test' } }] }),
        rec({ toolCalls: [{ name: 'note', input: { text: 'page 1: target absent' } }, { name: 'read_page', input: {} }] }),
        rec({ toolCalls: [{ name: 'activate_item', input: { item: 3, ...act } }] }),
        rec({ toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }),
      ],
    });
    const activated: number[] = [];
    h.platform.a11y.pageText = async () => ({ ...PAGE, text: PAGE.text.replaceAll('example-target.test', 'other.example') });
    h.platform.a11y.activateItem = async (n: number) => { activated.push(n); return 'link "Next page"'; };
    await h.session.send('find it');
    expect(offeredTools(prompts[0]!)).toEqual(expect.arrayContaining(['read_page', 'activate_item', 'open_url', 'note']));
    const second = promptTexts(prompts[1]!).join('\n');
    expect(second).toContain('does not appear anywhere in the page text');
    const third = promptTexts(prompts[2]!).join('\n');
    expect(third).toContain('[#3 link "Next page"');
    expect(third).toContain('page 1: target absent'); // notes, in the system prompt
    expect(activated).toEqual([3]);
    const call = h.of('tool-call').find((e) => e.call.name === 'activate_item')!;
    expect(call.call.targetLabels).toEqual({ target: 'Next page' });
  });

  it('steps that only look, wait or annotate are not counted as a loop (e.g. waiting for the user)', async () => {
    const steps = [
      ...Array.from({ length: 15 }, () => ({ toolCalls: [{ name: 'wait', input: { seconds: 0 } }] })),
      { toolCalls: [{ name: 'done', input: { summary: 'the user did it' } }] },
    ];
    const h = setup({ steps });
    h.platform.desktop.actionsChangeScreen = false;
    await h.session.send('wait for me');
    expect(h.of('done').at(-1)).toMatchObject({ summary: 'the user did it' });
    expect(h.of('done').at(-1)!.reason).toBeUndefined();
  });

  it('an app without a document says plainly that read_page cannot read it, and is never progress', async () => {
    const prompts: LanguageModelV4CallOptions[] = [];
    const rec = (s: object) => (call: LanguageModelV4CallOptions) => { prompts.push(call); return s; };
    const h = setup({
      steps: [
        rec({ toolCalls: [{ name: 'read_page', input: {} }] }),
        rec({ toolCalls: [{ name: 'read_page', input: {} }] }),
        rec({ toolCalls: [{ name: 'read_page', input: {} }] }),
        rec({ toolCalls: [{ name: 'done', input: { summary: 'x' } }] }),
      ],
    });
    h.platform.a11y.pageText = async () => ({ app: 'electron-app', title: 'Some app', document: false, truncated: false, nodes: 9, items: 2, text: '[#1 button "Minimise"] [#2 button "Close"] Some app' });
    h.platform.a11y.activateItem = async () => 'x';
    await h.session.send('read it');
    const second = promptTexts(prompts[1]!).join('\n');
    expect(second).toContain('NO PAGE TEXT');
    expect(second).toContain('calling it again will not help');
    expect(second).toContain('Window frame text');
    const third = promptTexts(prompts[2]!).join('\n');
    expect(third).not.toContain('Same text as your previous read');
  });

  it('a window that cannot be read gives an explicit "no page text" result, not a bare error', async () => {
    const prompts: LanguageModelV4CallOptions[] = [];
    const rec = (s: object) => (call: LanguageModelV4CallOptions) => { prompts.push(call); return s; };
    const h = setup({ steps: [rec({ toolCalls: [{ name: 'read_page', input: {} }] }), rec({ toolCalls: [{ name: 'done', input: { summary: 'x' } }] })] });
    h.platform.a11y.pageText = async () => { throw new Error('no active window'); };
    h.platform.a11y.activateItem = async () => 'x';
    await h.session.send('read it');
    const second = promptTexts(prompts[1]!).join('\n');
    expect(second).toContain('NO PAGE TEXT: read_page could not read the active window (no active window)');
    expect(h.of('done')).toHaveLength(1);
  });

  it('page tools are not offered without the platform support', async () => {
    let tools: string[] = [];
    const h = setup({ steps: [(call: LanguageModelV4CallOptions) => { tools = offeredTools(call); return { toolCalls: [{ name: 'done', input: { summary: 'x' } }] }; }] });
    await h.session.send('x');
    expect(h.of('done')).toHaveLength(1);
    expect(tools).not.toContain('read_page');
    expect(tools).not.toContain('activate_item');
    expect(tools).toContain('note');
  });
});
