/**
 * `read_page` result formatting: the page text of `A11yApi.pageText` turned into what the model
 * reads (whole text, or only the lines that contain a word), and the `[#N role "label" → url]`
 * items parsed so `activate_item` can show and check what it is about to press.
 * Pure functions; the text is screen-derived and is wrapped as untrusted data by the caller.
 */
import type { PageText } from '../contracts/platform';
import { PAGE_TEXT_PREFIX } from './context';
import type { UntrustedSource } from './untrusted';

export interface PageItem { n: number; role: string; label: string; url?: string }

const ITEM_RE = /\[#(\d+) ([a-z]+) "((?:[^"\\\n]|\\.)*?)"(?: → ([^\s\]]+))?[^\]\n]*\]/g;

export function parsePageItems(text: string): Map<number, PageItem> {
  const out = new Map<number, PageItem>();
  for (const m of text.matchAll(ITEM_RE)) {
    const it: PageItem = { n: Number(m[1]), role: m[2]!, label: m[3]! };
    if (m[4]) it.url = m[4];
    out.set(it.n, it);
  }
  return out;
}

/** Lower case, no accents, single spaces: "Randonnée  LAC" → "randonnee lac". */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export interface DescribeOptions {
  find?: string;
  /** Longest text returned without `find` (default 12 000). */
  maxChars?: number;
  /** Wraps screen-derived text as untrusted data. */
  wrap: (label: UntrustedSource, text: string) => string;
}

/**
 * The app exposes no document (no web page / text content in its accessibility tree): say so plainly
 * so the model changes method instead of reading window buttons as if they were the page, or calling
 * read_page again. The window's own labels are still given (they can help), clearly marked as such.
 */
export const NO_DOCUMENT_NOTE =
  'NO PAGE TEXT: this app does not expose the content of its page or document to accessibility tools, so read_page cannot read it (calling it again will not help). What follows is only the text of the window frame (title, toolbar buttons), NOT the page. Read the content on the screenshot instead (scroll, zoom out with ctrl+minus, or search with ctrl+F), or open the address in a browser that read_page can read.';

function describeNoDocument(page: PageText, o: DescribeOptions): string {
  const meta = [`app: ${page.app}`, `title: ${page.title}`];
  if (page.url) meta.push(`address: ${page.url}`);
  const frame = clip(page.text.replace(/\s+\n/g, '\n').trim(), 1500);
  return `${PAGE_TEXT_PREFIX}no document; ${page.items} window control${page.items === 1 ? '' : 's'}): ${NO_DOCUMENT_NOTE}\n${o.wrap('page-text', `${meta.join('\n')}\n\nWindow frame text:\n${frame || '(none)'}`)}`;
}

/**
 * The tool result. First line starts with `Page text (` (context pruning relies on it); the page's
 * own words (title, address, text) are inside the untrusted block.
 */
export function describePageResult(page: PageText, o: DescribeOptions): string {
  if (!page.document) return describeNoDocument(page, o);
  const lines = page.text.split('\n');
  const facts = [
    `${page.items} numbered item${page.items === 1 ? '' : 's'}`,
    `${lines.length} lines`,
    page.document ? 'whole document, visible or not' : 'no document found: text of the whole window',
  ];
  if (page.truncated) facts.push('the page is very long: its text was cut');
  const meta = [`app: ${page.app}`, `title: ${page.title}`];
  if (page.url) meta.push(`address: ${page.url}`);
  const find = o.find?.trim();
  if (find) {
    const needle = foldText(find);
    const hits: string[] = [];
    let count = 0;
    lines.forEach((l, i) => {
      if (!foldText(l).includes(needle)) return;
      count++;
      if (hits.length < 40) hits.push(`L${i + 1}: ${clip(l, 400)}`);
    });
    const head = `${PAGE_TEXT_PREFIX}find; ${facts.join('; ')}): `;
    const summary = count
      ? `${count} line${count === 1 ? '' : 's'} of ${lines.length} contain “${clip(find, 80)}”${count > hits.length ? ` (first ${hits.length} shown)` : ''}.`
      : `“${clip(find, 80)}” does not appear anywhere in the page text (${lines.length} lines read${page.truncated ? ', but the text was cut: the end of the page was not read' : ', the whole page'}).`;
    // The links / buttons too (labels only): the model needs "Next" & co. to move on, and their numbers
    // must be the ones activate_item uses (seen in a run: a model guessed "#20" from a find result).
    const all = [...parsePageItems(page.text).values()].map((it) => `[#${it.n} ${it.role} "${clip(it.label, 50)}"]`);
    const shown = all.join(' ').length <= 3000 ? all : [...all.slice(0, 30), '…', ...all.slice(-30)];
    const items = shown.length ? ['', `Numbered items of the page (for activate_item): ${shown.join(' ')}`] : [];
    return `${head}${summary}\n${o.wrap('page-text', [...meta, '', ...hits, ...items].join('\n'))}`;
  }
  const max = o.maxChars ?? 12000;
  let body = page.text;
  let note = '';
  if (body.length > max) {
    body = body.slice(0, max);
    note = `\n(Text cut at ${max} of ${page.text.length} characters: call read_page with find to search the rest, or with a larger max_chars.)`;
  }
  return `${PAGE_TEXT_PREFIX}${facts.join('; ')}):\n${o.wrap('page-text', `${meta.join('\n')}\n\n${body}`)}${note}`;
}
