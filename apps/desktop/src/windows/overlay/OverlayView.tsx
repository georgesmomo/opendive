import { useEffect, useReducer, useState, type CSSProperties } from 'react';
import type { Annotation } from '@opendive/core';
import type { Bus } from '@/app/bus';
import { annotationToCss, arrowHead, browserGeometry, FALLBACK_GEOMETRY, toCssPoint, type OverlayGeometry } from './geometry';
import { initialOverlayState, overlayReducer, type OverlayState } from './state';

/** Brand green (#00C389 family): visible on light and dark desktops, with a white halo. */
const STROKE = 'oklch(0.74 0.165 163)';
const HALO = 'rgb(255 255 255 / 0.9)';
/** Full autopilot: amber. */
const AUTOPILOT = 'oklch(0.8 0.17 70)';
const EXIT_MS = 220;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const h = () => setReduced(mq.matches);
    mq.addEventListener?.('change', h);
    return () => mq.removeEventListener?.('change', h);
  }, []);
  return reduced;
}

/** A shape drawn twice (white halo under the coloured stroke) so it reads on any background. */
function Stroke({ children }: { children: (p: { stroke: string; width: number }) => React.ReactNode }) {
  return (
    <>
      {children({ stroke: HALO, width: 6 })}
      {children({ stroke: STROKE, width: 3 })}
    </>
  );
}

function Label({ x, y, text }: { x: number; y: number; text: string }) {
  return (
    <div
      dir="auto"
      className="absolute max-w-[320px] rounded-md px-2 py-1 text-[13px] font-medium leading-tight shadow-lg"
      style={{ left: x, top: y, background: 'oklch(0.232 0.012 245 / 0.94)', color: 'white', border: `1px solid ${STROKE}` }}
    >
      {text}
    </div>
  );
}

function Shape({ a, leaving, reduced }: { a: Annotation; leaving: boolean; reduced: boolean }) {
  const anim: CSSProperties = reduced
    ? { opacity: leaving ? 0 : 1 }
    : { animation: leaving ? `od-ann-in ${EXIT_MS}ms ease-in reverse forwards` : 'od-ann-in 0.22s ease-out both', transformBox: 'fill-box', transformOrigin: 'center' };
  switch (a.kind) {
    case 'circle':
      return (
        <g style={anim} data-annotation={a.id}>
          <Stroke>{(s) => <circle cx={a.center.x} cy={a.center.y} r={a.radius} fill="none" stroke={s.stroke} strokeWidth={s.width} />}</Stroke>
        </g>
      );
    case 'box':
      return (
        <g style={anim} data-annotation={a.id}>
          <Stroke>{(s) => <rect x={a.rect.x} y={a.rect.y} width={a.rect.width} height={a.rect.height} rx={6} fill="none" stroke={s.stroke} strokeWidth={s.width} />}</Stroke>
        </g>
      );
    case 'highlight':
      return (
        <g style={anim} data-annotation={a.id}>
          <rect x={a.rect.x} y={a.rect.y} width={a.rect.width} height={a.rect.height} rx={4} fill="oklch(0.85 0.17 95 / 0.35)" stroke="oklch(0.8 0.17 90 / 0.8)" strokeWidth={1.5} />
        </g>
      );
    case 'arrow': {
      const [h1, h2] = arrowHead(a.from, a.to);
      return (
        <g style={anim} data-annotation={a.id} strokeLinecap="round" strokeLinejoin="round">
          <Stroke>
            {(s) => (
              <>
                <line x1={a.from.x} y1={a.from.y} x2={a.to.x} y2={a.to.y} stroke={s.stroke} strokeWidth={s.width} />
                <polyline points={`${h1.x},${h1.y} ${a.to.x},${a.to.y} ${h2.x},${h2.y}`} fill="none" stroke={s.stroke} strokeWidth={s.width} />
              </>
            )}
          </Stroke>
        </g>
      );
    }
    case 'text':
      return null;
  }
}

/** Where an annotation's label goes (CSS px). */
function labelAnchor(a: Annotation): { x: number; y: number; text: string } | null {
  switch (a.kind) {
    case 'circle':
      return a.label ? { x: a.center.x + a.radius * 0.7, y: a.center.y - a.radius - 30, text: a.label } : null;
    case 'box':
      return a.label ? { x: a.rect.x, y: Math.max(0, a.rect.y - 32), text: a.label } : null;
    case 'arrow':
      return a.label ? { x: a.from.x + 8, y: a.from.y - 32, text: a.label } : null;
    case 'text':
      return { x: a.at.x, y: a.at.y, text: a.text };
    case 'highlight':
      return null;
  }
}

export function OverlayCursor({ state, geometry, reduced }: { state: OverlayState; geometry: OverlayGeometry; reduced: boolean }) {
  if (!state.cursor) return null;
  const p = toCssPoint(state.cursor, geometry);
  const ms = reduced ? 0 : state.moveMs;
  return (
    <div
      data-testid="ghost-cursor"
      className="absolute left-0 top-0"
      style={{
        transform: `translate3d(${p.x}px, ${p.y}px, 0)`,
        transition: ms ? `transform ${ms}ms cubic-bezier(0.22, 0.8, 0.3, 1)` : 'none',
        willChange: 'transform',
      }}
    >
      {state.clickSeq > 0 && !reduced && (
        <span
          key={state.clickSeq}
          className="absolute left-0 top-0 size-12 rounded-full border-2"
          style={{ borderColor: STROKE, background: 'oklch(0.74 0.165 163 / 0.25)', animation: 'od-ripple 0.55s ease-out forwards' }}
        />
      )}
      {state.clickSeq > 0 && reduced && (
        <span key={state.clickSeq} className="absolute -left-3 -top-3 size-6 rounded-full border-2" style={{ borderColor: STROKE }} />
      )}
      <svg width="26" height="30" viewBox="0 0 26 30" className="absolute left-0 top-0 drop-shadow-[0_2px_4px_rgba(0,0,0,0.45)]">
        <path d="M2 2 L2 22 L7.5 17.2 L11.6 26.4 L15.2 24.8 L11.2 15.8 L18.6 15.8 Z" fill={STROKE} stroke="white" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function OverlayStage({ state, geometry, reduced }: { state: OverlayState; geometry: OverlayGeometry; reduced: boolean }) {
  const items = state.items.map((i) => ({ ...i, css: annotationToCss(i.annotation, geometry) }));
  return (
    <div className="fixed inset-0 overflow-hidden" data-testid="overlay-stage">
      {state.acting && (
        <div
          data-testid="acting-edge"
          data-autopilot={state.autopilot || undefined}
          className="absolute inset-0"
          style={{
            // full autopilot: a thicker amber edge, unmistakable from the normal green one
            boxShadow: state.autopilot
              ? `inset 0 0 0 4px ${AUTOPILOT} , inset 0 0 44px 6px oklch(0.75 0.17 60 / 0.35)`
              : 'inset 0 0 0 2px oklch(0.74 0.165 163 / 0.75), inset 0 0 36px 4px oklch(0.74 0.165 163 / 0.28)',
            animation: reduced ? undefined : 'od-edge 2.4s ease-in-out infinite',
          }}
        />
      )}
      {state.acting && state.autopilot && (
        <div
          data-testid="autopilot-badge"
          dir="auto"
          className="absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded-full px-3 py-1 text-[13px] font-semibold shadow-lg"
          style={{ background: AUTOPILOT, color: 'oklch(0.2 0.02 60)', border: '2px solid white' }}
        >
          {state.autopilotLabel ?? 'Full autopilot'}
        </div>
      )}
      <svg className="absolute inset-0 size-full" aria-hidden>
        {items.map((i) => (
          <Shape key={i.annotation.id} a={i.css} leaving={i.leaving} reduced={reduced} />
        ))}
      </svg>
      {items.map((i) => {
        const l = labelAnchor(i.css);
        return l ? (
          <div key={i.annotation.id} style={reduced ? undefined : { animation: i.leaving ? `od-ann-in ${EXIT_MS}ms ease-in reverse forwards` : 'od-ann-in 0.22s ease-out both' }}>
            <Label {...l} />
          </div>
        ) : null;
      })}
      <OverlayCursor state={state} geometry={geometry} reduced={reduced} />
    </div>
  );
}

export function OverlayView({ bus, geometrySource }: { bus: Bus; geometrySource?: (cb: (g: OverlayGeometry) => void) => () => void }) {
  const [state, dispatch] = useReducer(overlayReducer, initialOverlayState);
  const [geometry, setGeometry] = useState<OverlayGeometry>(() => (geometrySource ? FALLBACK_GEOMETRY : browserGeometry()));
  const reduced = useReducedMotion();

  useEffect(() => bus.on('overlay', (m) => dispatch({ type: 'command', command: m.command })), [bus]);

  useEffect(() => {
    if (geometrySource) return geometrySource(setGeometry);
    const h = () => setGeometry(browserGeometry());
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, [geometrySource]);

  const leaving = state.items.some((i) => i.leaving);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => dispatch({ type: 'purge' }), reduced ? 0 : EXIT_MS);
    return () => clearTimeout(id);
  }, [leaving, reduced]);

  return <OverlayStage state={state} geometry={geometry} reduced={reduced} />;
}
