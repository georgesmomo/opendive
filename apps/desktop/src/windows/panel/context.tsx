import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import type { PanelController, PanelState } from './controller';

export const PanelContext = createContext<PanelController | null>(null);

export function usePanel(): PanelController {
  const c = useContext(PanelContext);
  if (!c) throw new Error('usePanel outside <PanelContext>');
  return c;
}

export function usePanelState<T>(selector: (s: PanelState) => T): T {
  return useStore(usePanel().store, selector);
}
