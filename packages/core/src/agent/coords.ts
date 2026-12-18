/**
 * Conversions between *image* pixels (what the model sees in a frame) and *screen* pixels
 * (physical pixels of the virtual desktop, what `Platform.input` expects).
 *
 * A frame covers `frame.screenRect` of the desktop and is encoded at `frame.width × frame.height`
 * (downscaled, never upscaled). The origin of `screenRect` may be negative (displays left of /
 * above the primary one).
 */
import type { Point, Rect } from '../contracts/platform';

/** The subset of `Frame` needed for coordinate maths. */
export interface FrameGeometry {
  width: number;
  height: number;
  screenRect: Rect;
}

function scaleX(g: FrameGeometry): number {
  return g.width > 0 ? g.screenRect.width / g.width : 1;
}
function scaleY(g: FrameGeometry): number {
  return g.height > 0 ? g.screenRect.height / g.height : 1;
}

/** Image px → screen px (rounded to the nearest physical pixel). */
export function imageToScreen(p: Point, g: FrameGeometry): Point {
  return {
    x: Math.round(g.screenRect.x + p.x * scaleX(g)),
    y: Math.round(g.screenRect.y + p.y * scaleY(g)),
  };
}

/** Screen px → image px (rounded). */
export function screenToImage(p: Point, g: FrameGeometry): Point {
  return {
    x: Math.round((p.x - g.screenRect.x) / scaleX(g)),
    y: Math.round((p.y - g.screenRect.y) / scaleY(g)),
  };
}

/** Screen rect → image rect (rounded outwards so a mark never shrinks below its element). */
export function screenRectToImage(r: Rect, g: FrameGeometry): Rect {
  const sx = scaleX(g);
  const sy = scaleY(g);
  const x1 = Math.floor((r.x - g.screenRect.x) / sx);
  const y1 = Math.floor((r.y - g.screenRect.y) / sy);
  const x2 = Math.ceil((r.x + r.width - g.screenRect.x) / sx);
  const y2 = Math.ceil((r.y + r.height - g.screenRect.y) / sy);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Image rect → screen rect. */
export function imageRectToScreen(r: Rect, g: FrameGeometry): Rect {
  const tl = imageToScreen({ x: r.x, y: r.y }, g);
  const br = imageToScreen({ x: r.x + r.width, y: r.y + r.height }, g);
  return { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
}

export function rectCenter(r: Rect): Point {
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
}

export function rectContains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

export function rectIntersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function rectArea(r: Rect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

/** True when the image point lies inside the encoded image. */
export function isInsideImage(p: Point, g: FrameGeometry): boolean {
  return p.x >= 0 && p.y >= 0 && p.x < g.width && p.y < g.height;
}

/** Identity geometry for a screen rect (image px == screen px offset by the rect origin). */
export function identityGeometry(screenRect: Rect): FrameGeometry {
  return { width: screenRect.width, height: screenRect.height, screenRect };
}
