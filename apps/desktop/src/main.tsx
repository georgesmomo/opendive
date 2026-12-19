import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import './i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DirectionRoot } from '@/components/DirectionRoot';
import { Toaster } from '@/components/ui/sonner';
import { currentWindowKind } from './windows';

const kind = currentWindowKind();
document.documentElement.dataset.window = kind;
// Frontend errors → the app log (the webview console is invisible in the desktop app).
void import('@/platform/tauri/diagnostics').then((m) => m.installWebviewDiagnostics(kind)).catch(() => undefined);

// One page per native window (src/pages/*): each applies theme + language from the settings store.
const pages = {
  panel: lazy(() => import('./pages/PanelPage')),
  overlay: lazy(() => import('./pages/OverlayPage')),
  settings: lazy(() => import('./pages/SettingsPage')),
} as const;
const Page = pages[kind];

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <DirectionRoot {...(kind === 'overlay' ? { fixed: 'ltr' as const } : {})}>
      <TooltipProvider>
        <Suspense fallback={null}>
          <Page />
        </Suspense>
        {kind === 'settings' && <Toaster />}
      </TooltipProvider>
    </DirectionRoot>
  </React.StrictMode>,
);
