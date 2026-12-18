/**
 * Some models (seen with gpt-5.4-mini on a French request) answer with the ARGUMENTS of a tool call
 * printed as text instead of calling the tool, e.g.
 *   {"question":"Voulez-vous que j'ouvre …?","choices":["…","…"]}
 * The panel then showed raw JSON and the task ended without doing anything. This module recognises
 * such replies so the session can treat them as what the model meant.
 */

export type DisguisedCall =
  | { kind: 'ask_user'; question: string; choices?: string[] }
  | { kind: 'done'; summary: string }
  /** JSON that looks like a tool call the session cannot run from text: ask the model to use the tool. */
  | { kind: 'other'; name?: string };

function stripFence(s: string): string {
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s.trim());
  return (m ? m[1]! : s).trim();
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** The tool call hidden in a text-only reply, or null when the text is ordinary prose. */
export function parseDisguisedToolCall(text: string | undefined): DisguisedCall | null {
  if (!text) return null;
  const body = stripFence(text);
  if (!body.startsWith('{') || !body.endsWith('}')) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(body);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  let o = obj as Record<string, unknown>;
  let name: string | undefined;
  // {"name": "ask_user", "arguments": {...}} / {"tool": "...", "input": {...}}
  const n = o.name ?? o.tool ?? o.function;
  const args = o.arguments ?? o.input ?? o.parameters ?? o.args;
  if (isStr(n) && args && typeof args === 'object' && !Array.isArray(args)) {
    name = n;
    o = args as Record<string, unknown>;
  } else if (isStr(n) && typeof args === 'string') {
    try {
      const parsed = JSON.parse(args) as unknown;
      if (parsed && typeof parsed === 'object') {
        name = n;
        o = parsed as Record<string, unknown>;
      }
    } catch {
      /* not JSON arguments */
    }
  }
  if ((name === undefined || name === 'ask_user') && isStr(o.question)) {
    const choices = Array.isArray(o.choices) ? o.choices.filter(isStr) : [];
    return choices.length ? { kind: 'ask_user', question: o.question, choices } : { kind: 'ask_user', question: o.question };
  }
  if ((name === undefined || name === 'done') && isStr(o.summary) && Object.keys(o).every((k) => k === 'summary' || k === 'success')) {
    return { kind: 'done', summary: o.summary };
  }
  if (name !== undefined) return { kind: 'other', name };
  // An object with typical action arguments (element / x,y / text / combo) is a disguised action too.
  if (['element', 'x', 'combo', 'text', 'direction', 'intent'].some((k) => k in o)) return { kind: 'other' };
  return null;
}
