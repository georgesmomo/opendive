/**
 * Tiny, safe Markdown subset for assistant text: paragraphs, bullet / numbered lists, fenced code,
 * **bold**, *italic*, `code` and [links](url) (shown, never navigated: the panel is the app window).
 * Builds React nodes, never HTML strings.
 */
import type { ReactNode } from 'react';

// No look-behind: older WKWebView (macOS) rejects it at parse time.
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\s][^*\n]*?\*(?!\w))/g;

export function renderInline(text: string, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const tok = m[0];
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = `${keyBase}-${n++}`;
    if (tok.startsWith('**')) out.push(<strong key={key} className="font-semibold">{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith('`')) out.push(<code key={key} className="rounded bg-surface-sunken px-1 py-px font-mono text-[0.88em]">{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('[')) {
      const close = tok.indexOf('](');
      out.push(
        <span key={key} className="text-brand-text underline decoration-brand/40 underline-offset-2" title={tok.slice(close + 2, -1)}>
          {tok.slice(1, close)}
        </span>,
      );
    } else out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    last = at + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { kind: 'p'; lines: string[] } | { kind: 'ul' | 'ol'; items: string[] } | { kind: 'code'; text: string };

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trimStart().startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) body.push(lines[i++]!);
      i++;
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      const prev = blocks[blocks.length - 1];
      const item = (ul ?? ol)![1]!;
      if (prev && prev.kind === kind) prev.items.push(item);
      else blocks.push({ kind, items: [item] });
      i++;
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const prev = blocks[blocks.length - 1];
    if (prev && prev.kind === 'p' && i > 0 && lines[i - 1]!.trim()) prev.lines.push(line);
    else blocks.push({ kind: 'p', lines: [line] });
    i++;
  }
  return blocks;
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <>
      {blocks.map((b, bi) => {
        if (b.kind === 'code') {
          return (
            <pre key={bi} className="od-scroll my-1.5 overflow-x-auto rounded-lg bg-surface-sunken px-3 py-2 font-mono text-xs leading-relaxed">
              {b.text}
            </pre>
          );
        }
        if (b.kind === 'p') {
          return (
            <p key={bi} className="[&:not(:first-child)]:mt-2">
              {b.lines.map((l, li) => (
                <span key={li}>
                  {li > 0 && <br />}
                  {renderInline(l, `${bi}-${li}`)}
                </span>
              ))}
            </p>
          );
        }
        const List = b.kind;
        return (
          <List key={bi} className={`my-1.5 space-y-0.5 ps-5 ${b.kind === 'ul' ? 'list-disc marker:text-brand' : 'list-decimal marker:text-dim'}`}>
            {b.items.map((it, ii) => (
              <li key={ii} className="ps-0.5">
                {renderInline(it, `${bi}-${ii}`)}
              </li>
            ))}
          </List>
        );
      })}
    </>
  );
}
