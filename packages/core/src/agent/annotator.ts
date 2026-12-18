/**
 * Draws Set-of-Marks numbers on a frame. Injectable so the desktop app can use a faster/native
 * implementation; the default uses OffscreenCanvas + createImageBitmap when available (webview,
 * workers) and otherwise returns the frame untouched (the text list still carries the bounds).
 */
import type { Frame } from '../contracts/platform';
import type { Mark } from './marks';

export interface ImageAnnotator {
  /** Return a frame with the marks drawn (same geometry; `mark.imageRect` is in image px). */
  drawMarks(frame: Frame, marks: Mark[]): Promise<Frame>;
}

export const passthroughAnnotator: ImageAnnotator = {
  async drawMarks(frame) { return frame; },
};

interface Ctx2D {
  strokeStyle: string; fillStyle: string; lineWidth: number; font: string; textBaseline: string;
  drawImage(img: unknown, x: number, y: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(t: string, x: number, y: number): void;
  measureText(t: string): { width: number };
}
interface OffscreenLike {
  getContext(kind: '2d'): Ctx2D | null;
  convertToBlob(o?: { type?: string; quality?: number }): Promise<Blob>;
}

const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#9a6324', '#800000'];

export function canvasAvailable(): boolean {
  const g = globalThis as Record<string, unknown>;
  return typeof g.OffscreenCanvas === 'function' && typeof g.createImageBitmap === 'function' && typeof g.Blob === 'function';
}

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function blobToB64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Default annotator (feature-detected). Never throws: on any failure the frame is returned as is. */
export function createCanvasAnnotator(opts: { quality?: number } = {}): ImageAnnotator {
  return {
    async drawMarks(frame, marks) {
      if (!canvasAvailable() || marks.length === 0) return frame;
      try {
        const g = globalThis as unknown as {
          OffscreenCanvas: new (w: number, h: number) => OffscreenLike;
          createImageBitmap: (b: Blob) => Promise<{ close?: () => void }>;
        };
        const bitmap = await g.createImageBitmap(new Blob([b64ToBytes(frame.dataBase64) as BlobPart], { type: frame.mime }));
        const canvas = new g.OffscreenCanvas(frame.width, frame.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return frame;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close?.();
        const fontPx = Math.max(10, Math.round(frame.width / 110));
        ctx.font = `bold ${fontPx}px sans-serif`;
        ctx.textBaseline = 'top';
        for (const m of marks) {
          const color = PALETTE[m.n % PALETTE.length]!;
          const r = m.imageRect;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.strokeRect(r.x, r.y, r.width, r.height);
          const label = String(m.n);
          const w = ctx.measureText(label).width + 6;
          const lx = Math.max(0, r.x);
          const ly = Math.max(0, r.y - fontPx - 4 < 0 ? r.y : r.y - fontPx - 4);
          ctx.fillStyle = color;
          ctx.fillRect(lx, ly, w, fontPx + 4);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(label, lx + 3, ly + 2);
        }
        const type = frame.mime === 'image/png' ? 'image/png' : frame.mime;
        const blob = await canvas.convertToBlob({ type, quality: (opts.quality ?? 70) / 100 });
        return { ...frame, mime: blob.type || type, dataBase64: await blobToB64(blob) };
      } catch {
        return frame;
      }
    },
  };
}
