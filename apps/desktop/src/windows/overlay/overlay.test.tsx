import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createBus, createMemoryHub } from '@/app/bus';
import { createBusOverlayApi } from '@/app/overlay-bridge';
import { annotationToCss, arrowHead, toCssLength, toCssPoint, toCssRect } from './geometry';
import { OverlayView } from './OverlayView';
import { initialOverlayState, overlayReducer } from './state';

describe('physical -> CSS conversion', () => {
  const g = { x: -1920, y: 0, width: 3840, height: 1080, scaleFactor: 2 };
  it('subtracts the window origin then divides by the scale factor', () => {
    expect(toCssPoint({ x: -1920, y: 0 }, g)).toEqual({ x: 0, y: 0 });
    expect(toCssPoint({ x: 0, y: 400 }, g)).toEqual({ x: 960, y: 200 });
    expect(toCssLength(60, g)).toBe(30);
  });
  it('handles a window left of the primary display and fractional scales', () => {
    expect(toCssPoint({ x: 150, y: 75 }, { x: 0, y: 0, width: 1, height: 1, scaleFactor: 1.5 })).toEqual({ x: 100, y: 50 });
  });
  it('treats a broken scale factor as 1', () => {
    expect(toCssPoint({ x: 10, y: 20 }, { x: 0, y: 0, width: 1, height: 1, scaleFactor: 0 })).toEqual({ x: 10, y: 20 });
  });
  it('converts rects and every annotation kind', () => {
    expect(toCssRect({ x: 100, y: 200, width: 40, height: 20 }, { x: 0, y: 0, width: 1, height: 1, scaleFactor: 2 })).toEqual({ x: 50, y: 100, width: 20, height: 10 });
    const c = { x: 0, y: 0, width: 1, height: 1, scaleFactor: 2 };
    expect(annotationToCss({ id: 'a', kind: 'circle', center: { x: 20, y: 40 }, radius: 10, label: 'x' }, c)).toMatchObject({ center: { x: 10, y: 20 }, radius: 5, label: 'x' });
    expect(annotationToCss({ id: 'a', kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 100, y: 50 } }, c)).toMatchObject({ to: { x: 50, y: 25 } });
    expect(annotationToCss({ id: 'a', kind: 'text', at: { x: 8, y: 8 }, text: 't' }, c)).toMatchObject({ at: { x: 4, y: 4 } });
    expect(annotationToCss({ id: 'a', kind: 'highlight', rect: { x: 2, y: 4, width: 6, height: 8 } }, c)).toMatchObject({ rect: { x: 1, y: 2, width: 3, height: 4 } });
  });
  it('arrow head points back from the tip', () => {
    const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(a.x).toBeLessThan(100);
    expect(b.x).toBeLessThan(100);
    expect(a.y).toBeCloseTo(-b.y);
  });
});

describe('overlay state', () => {
  const cmd = (command: Parameters<typeof overlayReducer>[1] extends infer A ? (A extends { command: infer C } ? C : never) : never) => ({ type: 'command' as const, command });
  it('first cursor appearance jumps, later moves animate for durationMs', () => {
    let s = overlayReducer(initialOverlayState, cmd({ cmd: 'setCursor', point: { x: 5, y: 5 }, durationMs: 400 }));
    expect(s).toMatchObject({ cursor: { x: 5, y: 5 }, moveMs: 0 });
    s = overlayReducer(s, cmd({ cmd: 'setCursor', point: { x: 50, y: 50 }, durationMs: 400 }));
    expect(s.moveMs).toBe(400);
    s = overlayReducer(s, cmd({ cmd: 'setCursor', point: null }));
    expect(s.cursor).toBeNull();
  });
  it('a click bumps the ripple counter', () => {
    let s = overlayReducer(initialOverlayState, cmd({ cmd: 'setCursor', point: { x: 1, y: 1 } }));
    s = overlayReducer(s, cmd({ cmd: 'setCursor', point: { x: 1, y: 1 }, clicking: true, durationMs: 0 }));
    expect(s.clickSeq).toBe(1);
  });
  it('annotate adds / replaces by id; clear marks items as leaving then purge removes them', () => {
    let s = overlayReducer(initialOverlayState, cmd({ cmd: 'annotate', items: [{ id: 'a', kind: 'text', at: { x: 0, y: 0 }, text: 'one' }, { id: 'b', kind: 'highlight', rect: { x: 0, y: 0, width: 1, height: 1 } }] }));
    s = overlayReducer(s, cmd({ cmd: 'annotate', items: [{ id: 'a', kind: 'text', at: { x: 0, y: 0 }, text: 'two' }] }));
    expect(s.items).toHaveLength(2);
    s = overlayReducer(s, cmd({ cmd: 'clear', ids: ['a'] }));
    expect(s.items.map((i) => [i.annotation.id, i.leaving])).toEqual([['a', true], ['b', false]]);
    s = overlayReducer(s, { type: 'purge' });
    expect(s.items.map((i) => i.annotation.id)).toEqual(['b']);
    s = overlayReducer(s, cmd({ cmd: 'clear' }));
    s = overlayReducer(s, { type: 'purge' });
    expect(s.items).toEqual([]);
  });
  it('activity toggles the screen edge', () => {
    expect(overlayReducer(initialOverlayState, cmd({ cmd: 'activity', active: true })).acting).toBe(true);
  });
});

describe('<OverlayView> over the bus', () => {
  it('draws the cursor at converted coordinates, annotations, labels and the acting edge', async () => {
    const hub = createMemoryHub();
    const panelBus = createBus(hub.connect(), 'panel');
    const overlayBus = createBus(hub.connect(), 'overlay');
    const geometry = { x: 0, y: 0, width: 2000, height: 1000, scaleFactor: 2 };
    render(<OverlayView bus={overlayBus} geometrySource={(cb) => (cb(geometry), () => {})} />);
    const api = createBusOverlayApi(panelBus);

    await act(async () => {
      await api.setCursor({ x: 400, y: 200 }, { durationMs: 300 });
      await api.annotate([
        { id: 'c', kind: 'circle', center: { x: 200, y: 200 }, radius: 40, label: 'Click here' },
        { id: 't', kind: 'text', at: { x: 600, y: 600 }, text: 'Then type' },
      ]);
      panelBus.publish({ type: 'overlay', command: { cmd: 'activity', active: true } });
    });
    expect(screen.getByTestId('ghost-cursor').style.transform).toBe('translate3d(200px, 100px, 0px)');
    expect(screen.getByText('Click here')).toBeInTheDocument();
    expect(screen.getByText('Then type')).toBeInTheDocument();
    expect(screen.getByTestId('acting-edge')).toBeInTheDocument();
    const circle = document.querySelector('[data-annotation="c"] circle');
    expect(circle?.getAttribute('r')).toBe('20');
    expect(circle?.getAttribute('cx')).toBe('100');

    await act(async () => {
      await api.setCursor(null);
      panelBus.publish({ type: 'overlay', command: { cmd: 'activity', active: false } });
    });
    expect(screen.queryByTestId('ghost-cursor')).toBeNull();
    expect(screen.queryByTestId('acting-edge')).toBeNull();
  });
});
