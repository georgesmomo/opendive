/**
 * Set-of-Marks: interactive accessibility nodes get a number the model can refer to
 * ("click element 12") instead of guessing pixels.
 */
import type { A11yNode, A11ySnapshot, Point, Rect } from '../contracts/platform';
import { identityGeometry, rectArea, rectCenter, rectIntersects, screenRectToImage, type FrameGeometry } from './coords';

export interface Mark {
  /** 1-based number shown to the model. */
  n: number;
  nodeId: string;
  role: string;
  name: string;
  value?: string;
  states: string[];
  /** Screen px. */
  bounds: Rect;
  /** Screen px. */
  center: Point;
  /** Image px in the frame the marks were built for. */
  imageRect: Rect;
}

/** Roles that are worth a mark even without a name. */
const ALWAYS_MARK = new Set(['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'slider', 'spinbutton', 'switch', 'entry', 'passwordtext', 'password']);
const STRUCTURAL = new Set(['window', 'application', 'frame', 'pane', 'panel', 'group', 'section', 'document', 'filler', 'generic', 'none', 'presentation', 'scrollpane', 'viewport', 'layered pane', 'root pane']);

/**
 * Build numbered marks from a snapshot. Nodes outside the frame, with empty bounds, or purely
 * structural and nameless are dropped. Order: top-to-bottom, left-to-right (stable numbering).
 */
export function buildMarks(snapshot: A11ySnapshot | null | undefined, frame?: FrameGeometry, maxMarks = 500): Mark[] {
  if (!snapshot) return [];
  const geom = frame ?? identityGeometry(boundingRect(snapshot.nodes.map((n) => n.bounds)));
  const kept: A11yNode[] = [];
  for (const node of snapshot.nodes) {
    if (rectArea(node.bounds) < 4) continue;
    if (node.states.includes('offscreen')) continue;
    if (!rectIntersects(node.bounds, geom.screenRect)) continue;
    const role = node.role.toLowerCase();
    const named = node.name.trim().length > 0;
    if (STRUCTURAL.has(role) && !named) continue;
    if (!named && !ALWAYS_MARK.has(role) && !node.value) continue;
    kept.push(node);
  }
  kept.sort((a, b) => (a.bounds.y - b.bounds.y) || (a.bounds.x - b.bounds.x));
  return kept.slice(0, maxMarks).map((node, i) => {
    const m: Mark = {
      n: i + 1,
      nodeId: node.id,
      role: node.role.toLowerCase(),
      name: node.name,
      states: node.states,
      bounds: node.bounds,
      center: rectCenter(node.bounds),
      imageRect: screenRectToImage(node.bounds, geom),
    };
    if (node.value !== undefined) m.value = node.value;
    return m;
  });
}

/**
 * Element list for snapshots whose bounds are window-relative (`coords: 'window'`, native Wayland
 * apps): the screen origin of the window is unknown, so no mark numbers and no coordinates are given
 * (the model must click by image coordinates). Same filtering as `buildMarks`, minus geometry.
 * The result is screen-derived text: the caller wraps it as untrusted data.
 */
export function formatElementContext(snapshot: A11ySnapshot | null | undefined, max = 500): string {
  if (!snapshot) return '';
  const lines: string[] = [];
  for (const node of snapshot.nodes) {
    if (node.states.includes('offscreen')) continue;
    const role = node.role.toLowerCase();
    const named = node.name.trim().length > 0;
    if (STRUCTURAL.has(role) && !named) continue;
    if (!named && !ALWAYS_MARK.has(role) && !node.value) continue;
    const states = node.states.filter((s) => SHOWN_STATES.includes(s));
    const value = node.value ? ` value="${clip(node.value, 60)}"` : '';
    lines.push(`${role} "${clip(node.name, 80)}"${value}${states.length ? ` (${states.join(', ')})` : ''}`);
    if (lines.length >= max) break;
  }
  return lines.join('\n');
}

function boundingRect(rects: Rect[]): Rect {
  if (rects.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.width); y2 = Math.max(y2, r.y + r.height);
  }
  return { x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1) };
}

const SHOWN_STATES = ['focused', 'disabled', 'checked', 'selected', 'expanded', 'collapsed', 'editable', 'pressed', 'required', 'protected'];

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * One line per mark: `[12] button "Send" (enabled) at 640,410 80x32`.
 * Coordinates are in image px (the frame the model sees). This text is screen-derived and MUST be
 * wrapped as untrusted data by the caller.
 */
export function formatMarks(marks: Mark[]): string {
  return marks
    .map((m) => {
      const states = m.states.filter((s) => SHOWN_STATES.includes(s));
      if (!m.states.includes('disabled')) states.unshift('enabled');
      const value = m.value ? ` value="${clip(m.value, 60)}"` : '';
      const r = m.imageRect;
      return `[${m.n}] ${m.role} "${clip(m.name, 80)}"${value} (${states.join(', ')}) at ${r.x},${r.y} ${r.width}x${r.height}`;
    })
    .join('\n');
}

export function findMark(marks: Mark[], n: number): Mark | undefined {
  return marks.find((m) => m.n === n);
}

/** Focused node in a snapshot, if any. */
export function focusedNode(snapshot: A11ySnapshot | null | undefined): A11yNode | undefined {
  return snapshot?.nodes.find((n) => n.states.includes('focused'));
}

