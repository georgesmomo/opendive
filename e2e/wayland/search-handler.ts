/**
 * Scripted "model" of the multi-page search scenario (e2e/wayland/search.sh, mock mode). It drives
 * the REAL page tools against a real Firefox: read_page finds the search field, activate_item
 * focuses it, type_text + Enter search, then for every results page read_page (whole text), count
 * the result links, and either answer (page, rank, overall position) or follow "Next page" with
 * activate_item. Without a "Next page" link: done, "not found". It never looks at pixels, so a pass
 * proves the native page text and item activation work on GNOME Wayland.
 * SEARCH_EXPECT (found|absent) only names the run; the handler decides from what it reads.
 */
/// <reference types="node" />
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MockChatRequest, MockTurn } from '../../packages/core/test/support/mock-llm-server';
import { call, type Scenario } from '../lib/util';

const TARGET = 'example-target.test';
const QUERY = 'randonnée lac';
const intent = { intent: 'e2e search', sensitive: 'none' };

function log(line: string) {
  if (process.env.OUT) appendFileSync(join(process.env.OUT, 'handler.log'), `${line}\n`);
}

interface Item { n: number; role: string; label: string; url?: string }
function items(text: string): Item[] {
  const out: Item[] = [];
  for (const m of text.matchAll(/\[#(\d+) ([a-z]+) "((?:[^"\\\n]|\\.)*?)"(?: → ([^\s\]]+))?[^\]\n]*\]/g)) {
    out.push({ n: Number(m[1]), role: m[2]!, label: m[3]!, ...(m[4] ? { url: m[4] } : {}) });
  }
  return out;
}

let phase: 'start' | 'focus' | 'typed' | 'searched' | 'reading' = 'start';
let pages = 0;

function turn(req: MockChatRequest): MockTurn {
  const last = req.lastToolResult ?? '';
  log(`#${req.index} phase=${phase} last=${last.slice(0, 120).replace(/\n/g, ' ')}`);
  switch (phase) {
    case 'start':
      phase = 'focus';
      return { toolCalls: [call('read_page', {})] };
    case 'focus': {
      const field = items(last).find((i) => i.role === 'textbox');
      if (!field) return { toolCalls: [call('done', { summary: `FAIL: no search field in the page text: ${last.slice(0, 300)}` })] };
      phase = 'typed';
      return { toolCalls: [call('activate_item', { item: field.n, ...intent })] };
    }
    case 'typed':
      phase = 'searched';
      return { toolCalls: [call('type_text', { text: QUERY, ...intent }), call('press_key', { combo: 'Enter', ...intent })] };
    case 'searched':
      phase = 'reading';
      return { toolCalls: [call('wait', { seconds: 2, until_change: true })] };
    case 'reading': {
      if (!last.startsWith('Page text (')) return { toolCalls: [call('read_page', {})] };
      pages++;
      const page = /\(page (\d+)\)/.exec(last)?.[1] ?? /Page (\d+) of about/.exec(last)?.[1] ?? '?';
      // results = links to other sites (the pagination links stay on the engine)
      const all = items(last);
      const results = all.filter((i) => i.role === 'link' && i.url && /^https?:\/\//.test(i.url) && !i.url.includes('127.0.0.1'));
      const rank = results.findIndex((r) => r.url!.includes(TARGET)) + 1;
      log(`page ${page}: ${results.length} results, target rank ${rank}`);
      if (rank > 0) {
        const p = Number(page);
        const overall = Number.isFinite(p) ? (p - 1) * 10 + rank : rank;
        return { toolCalls: [call('done', { summary: `Le site ${TARGET} apparaît en page ${page}, au rang ${rank} de la page, soit la position ${overall}.` })] };
      }
      const next = all.find((i) => i.role === 'link' && /next page/i.test(i.label));
      if (!next || pages > 10) return { toolCalls: [call('done', { summary: `Le site ${TARGET} n'apparaît pas dans les résultats : ${pages} pages vérifiées.` })] };
      return { toolCalls: [call('note', { text: `page ${page}: absent` }), call('activate_item', { item: next.n, ...intent }), call('wait', { seconds: 2, until_change: true })] };
    }
  }
}

const scenario: Scenario = {
  settings: { general: { language: 'fr' } },
  handler: (req) => turn(req),
};
export default scenario;
