/**
 * Physical pixels (contract `Point`s: virtual desktop, origin = primary display top-left) -> CSS
 * pixels of the overlay webview: `css = (point - origin) / scaleFactor`.
 */
import type { Annotation, Point, Rect } from '@opendive/core';

export interface OverlayGeometry {
  /** Physical px of the overlay window's top-left corner on the virtual desktop. */
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

export const FALLBACK_GEOMETRY: OverlayGeometry = { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 };

const scale = (g: OverlayGeometry) => (g.scaleFactor > 0 ? g.scaleFactor : 1);

export function toCssPoint(p: Point, g: OverlayGeometry): Point {
  return { x: (p.x - g.x) / scale(g), y: (p.y - g.y) / scale(g) };
}

export const toCssLength = (n: number, g: OverlayGeometry): number => n / scale(g);

export function toCssRect(r: Rect, g: OverlayGeometry): Rect {
  const o = toCssPoint({ x: r.x, y: r.y }, g);
  return { x: o.x, y: o.y, width: toCssLength(r.width, g), height: toCssLength(r.height, g) };
}

/** The same annotation with every coordinate in CSS px. */
export function annotationToCss(a: Annotation, g: OverlayGeometry): Annotation {
  switch (a.kind) {
    case 'circle':
      return { ...a, center: toCssPoint(a.center, g), radius: toCssLength(a.radius, g) };
    case 'box':
      return { ...a, rect: toCssRect(a.rect, g) };
    case 'highlight':
      return { ...a, rect: toCssRect(a.rect, g) };
    case 'arrow':
      return { ...a, from: toCssPoint(a.from, g), to: toCssPoint(a.to, g) };
    case 'text':
      return { ...a, at: toCssPoint(a.at, g) };
  }
}

/** Arrow head: two short segments around the tip, `size` CSS px long. */
export function arrowHead(from: Point, to: Point, size = 12): [Point, Point] {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  return [
    { x: to.x - size * Math.cos(a - spread), y: to.y - size * Math.sin(a - spread) },
    { x: to.x - size * Math.cos(a + spread), y: to.y - size * Math.sin(a + spread) },
  ];
}

/** In a plain browser the "screen" is the tab. */
export function browserGeometry(): OverlayGeometry {
  return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight, scaleFactor: 1 };
}
