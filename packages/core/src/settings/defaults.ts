import type { FullAutopilotSettings, Settings } from '../contracts/settings';
import { sensitiveKinds } from './schema';

/** Apps blocked out of the box: anything that holds the user's secrets. Lower-case app names. */
export const DEFAULT_BLOCKED_APPS: readonly string[] = [
  'keepassxc', 'keepass', 'keepassxc-proxy',
  'bitwarden', '1password', '1password-beta', 'lastpass', 'dashlane', 'proton-pass', 'enpass', 'nordpass',
  // OS credential stores
  'seahorse', 'gnome-keyring', 'keychain access', 'keychainaccess', 'credential manager', 'credwiz',
];

/**
 * Full autopilot options before the user ever turns it on: warning not yet read, "this task only",
 * no time limit, block list kept, the agent decides by itself when a reasonable default exists.
 */
export function defaultFullAutopilot(): FullAutopilotSettings {
  return { acknowledged: false, scope: 'task', autoReturnMinutes: 0, keepBlockList: true, questions: 'decide' };
}

/** Desktop system family, for the few defaults that must differ per system. */
export type HostOs = 'linux' | 'windows' | 'macos';

/**
 * The system the UI runs on, read from the webview's user agent (WebView2 says "Windows NT", WKWebView
 * "Macintosh", WebKitGTK "X11; Linux"). Anything else (Node, jsdom in unit tests) counts as Linux, so
 * tests are deterministic on every CI system.
 */
export function detectHostOs(): HostOs {
  const ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  if (/Windows NT|Windows Phone|Win64|Win32/.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos';
  return 'linux';
}

/**
 * Default global shortcuts per system. Only the defaults differ: a saved shortcut is never changed.
 * - Windows keeps `Ctrl+Shift+Esc` for Task Manager (it can never be registered), so Stop is
 *   `Ctrl+Alt+Escape`, which no stock Windows shortcut uses.
 * - macOS uses `Control+Space` for "select the previous input source" (and `Command+Space` for
 *   Spotlight, `Shift+Command+Space` for Siri from macOS 27), so the panel toggle is `Option+Space`.
 * Sources: the Microsoft and Apple keyboard shortcut lists, see docs/PORTING.md.
 */
export function defaultShortcuts(os: HostOs = detectHostOs()): Settings['shortcuts'] {
  return {
    togglePanel: os === 'macos' ? 'Alt+Space' : 'Ctrl+Space',
    pushToTalk: 'Ctrl+Shift+Space',
    stop: os === 'windows' ? 'Ctrl+Alt+Escape' : 'Ctrl+Shift+Escape',
    toggleVoiceText: '',
    cycleMode: '',
    openSettings: '',
    doubleEscapeStops: true,
  };
}

/**
 * Factory (not a constant) so callers can never mutate shared defaults. `os` defaults to the system
 * the UI runs on (only the shortcuts depend on it).
 */
export function defaultSettings(os: HostOs = detectHostOs()): Settings {
  return {
    version: 1,
    general: {
      // English whatever the desktop locale; Settings → General and the wizard switch it.
      language: 'en',
      theme: 'system',
      launchAtLogin: false,
      window: { alwaysOnTop: true, showInTaskbar: true },
      defaultMode: 'act',
      telemetry: false,
    },
    providers: [],
    roles: {
      orchestrator: null,
      vision: null,
      fast: null,
      realtime: null,
      stt: null,
      tts: null,
    },
    capture: {
      mode: 'capture',
      strategy: 'adaptive',
      minIntervalMs: 500,
      maxIntervalMs: 5000,
      fixedIntervalMs: 2000,
      changeThreshold: 0.03,
      target: 'active-window',
      maxWidth: 1280,
      format: 'jpeg',
      quality: 70,
      video: { fps: 1, autoOffIdleSec: 120, costWarningAcknowledged: false },
    },
    perception: { accessibilityTree: true, setOfMarks: true, maxNodes: 150 },
    voice: {
      enabled: true,
      engine: 'pipeline',
      trigger: 'push-to-talk',
      wakePhrase: 'hey dive',
      // The desktop's language (see resolveVoiceLanguage), not the interface's: the interface is
      // English by default, a French speaker still speaks French. "ui" and "auto" stay available.
      language: 'system',
      speakResponses: true,
      // Off: without echo cancellation, laptop speakers would make the answer interrupt itself.
      bargeIn: false,
      endOfSpeechMs: 700,
      // Noise suppression + near-voice gate on by default (see voice/isolation.ts). `strict`
      // chosen on the bench (docs/PROGRESS.md, Lot I): no false trigger from a TV / babble once
      // the user's voice is known, word accuracy unchanged in a quiet room.
      isolation: 'strict',
      // While a task runs, what the user says is a new instruction for it (stop / pause / resume /
      // yes / no stay commands); noise and far voices are filtered by the isolation, not by a keyword.
      duringTask: 'steer',
      replyAloud: true,
      micMuted: false,
      muteWhileWorking: false,
    },
    speed: { model: 'default', cursor: 'balanced' },
    safety: {
      confirm: 'sensitive',
      autonomy: 'semi',
      fullAutopilot: defaultFullAutopilot(),
      alwaysAllow: [],
      skillsMayRaise: false,
      sensitiveKinds: [...sensitiveKinds],
      appPolicy: 'blocklist',
      allowedApps: [],
      blockedApps: [...DEFAULT_BLOCKED_APPS],
      pauseOnUserInput: true,
      maxStepsPerTask: 50,
      allowShell: false,
    },
    shortcuts: defaultShortcuts(os),
    instructions: '',
    skills: { disabled: [], hotkeys: {} },
    budget: { dailyUsd: 0, sessionUsd: 0 },
    onboardingDone: false,
    lastSeenVersion: '',
  };
}
