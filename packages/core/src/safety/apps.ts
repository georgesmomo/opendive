/**
 * App policy: which application an action lands in, and whether the agent may act there.
 */
import type { AppsApi, Point, WindowInfo } from '../contracts/platform';
import type { SafetySettings } from '../contracts/settings';
import { rectContains } from '../agent/coords';

/** App names that identify OpenDive's own windows (panel, overlay, settings). */
export const SELF_APP_NAMES = ['opendive', 'open-dive', 'opendive-desktop', '@opendive/desktop'];

export function normalizeAppName(name: string): string {
  return name.trim().toLowerCase().replace(/\.(exe|app)$/i, '');
}

function tokens(name: string): string[] {
  return normalizeAppName(name).split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Lenient match: equal names, or one is a whole token of the other
 * ("chrome" matches "google-chrome", "code" matches "code-insiders").
 */
export function appMatches(app: string, entry: string): boolean {
  const a = normalizeAppName(app);
  const e = normalizeAppName(entry);
  if (!a || !e) return false;
  if (a === e) return true;
  const at = tokens(a);
  const et = tokens(e);
  if (et.length === 1 && at.includes(et[0]!)) return true;
  if (at.length === 1 && et.includes(at[0]!)) return true;
  // multi-word entries ("keychain access"): all tokens present in order
  return et.length > 1 && et.join(' ') === at.join(' ');
}

export function isSelfWindow(w: Pick<WindowInfo, 'app' | 'title'> | null | undefined, selfNames: string[] = SELF_APP_NAMES): boolean {
  if (!w) return false;
  return selfNames.some((n) => normalizeAppName(w.app) === normalizeAppName(n));
}

/**
 * The window an action lands in: the top-most window containing `point` (windows() is front to
 * back, the focused window wins ties), else the active window.
 */
export async function resolveTargetWindow(apps: AppsApi, point?: Point): Promise<WindowInfo | null> {
  if (point) {
    const wins = await apps.windows();
    const containing = wins.filter((w) => rectContains(w.bounds, point));
    const focused = containing.find((w) => w.focused);
    if (focused) return focused;
    if (containing[0]) return containing[0];
  }
  return apps.activeWindow();
}

export interface AppPolicyInput {
  /** Target app name; null when unknown. */
  app: string | null;
  safety: Pick<SafetySettings, 'appPolicy' | 'allowedApps' | 'blockedApps'>;
  /** Apps a running skill is restricted to. */
  skillApps?: string[];
  /** True when the target is one of OpenDive's own windows. */
  isSelf?: boolean;
}

export interface AppPolicyResult { allowed: boolean; reason?: string }

export function checkAppPolicy(i: AppPolicyInput): AppPolicyResult {
  if (i.isSelf) {
    return { allowed: false, reason: 'The target is an OpenDive window. The agent never acts on its own interface; focus the app you want to control first (open_app or focus_window).' };
  }
  const app = i.app ? normalizeAppName(i.app) : null;
  if (app && i.safety.blockedApps.some((b) => appMatches(app, b))) {
    return { allowed: false, reason: `The app "${app}" is on the user's block list. Do not act in it.` };
  }
  if (i.safety.appPolicy === 'allowlist') {
    if (!app) return { allowed: false, reason: 'The target app could not be identified (this desktop does not report the active window) and only allow-listed apps may be controlled, so the action is refused.' };
    if (!i.safety.allowedApps.some((a) => appMatches(app, a))) {
      return { allowed: false, reason: `The app "${app}" is not on the user's allow list (${i.safety.allowedApps.join(', ') || 'empty'}).` };
    }
  }
  if (i.skillApps && i.skillApps.length > 0) {
    if (!app || !i.skillApps.some((a) => appMatches(app, a))) {
      return { allowed: false, reason: `The active skill may only act in: ${i.skillApps.join(', ')}.` };
    }
  }
  return { allowed: true };
}
