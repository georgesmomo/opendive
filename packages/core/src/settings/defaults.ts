import type { Settings } from '../contracts/settings';
import { sensitiveKinds } from './schema';

/** Apps blocked out of the box: anything that holds the user's secrets. Lower-case app names. */
export const DEFAULT_BLOCKED_APPS: readonly string[] = [
  'keepassxc', 'keepass', 'keepassxc-proxy',
  'bitwarden', '1password', '1password-beta', 'lastpass', 'dashlane', 'proton-pass', 'enpass', 'nordpass',
  // OS credential stores
  'seahorse', 'gnome-keyring', 'keychain access', 'keychainaccess', 'credential manager', 'credwiz',
];

/** Factory (not a constant) so callers can never mutate shared defaults. */
export function defaultSettings(): Settings {
  return {
    version: 1,
    general: {
      language: 'system',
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
      // Same language as the interface (see resolveVoiceLanguage); "auto" stays available.
      language: 'ui',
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
      sensitiveKinds: [...sensitiveKinds],
      appPolicy: 'blocklist',
      allowedApps: [],
      blockedApps: [...DEFAULT_BLOCKED_APPS],
      pauseOnUserInput: true,
      maxStepsPerTask: 50,
      allowShell: false,
    },
    shortcuts: {
      togglePanel: 'Ctrl+Space',
      pushToTalk: 'Ctrl+Shift+Space',
      stop: 'Ctrl+Shift+Escape',
      toggleVoiceText: '',
      cycleMode: '',
      openSettings: '',
      doubleEscapeStops: true,
    },
    instructions: '',
    skills: { disabled: [], hotkeys: {} },
    budget: { dailyUsd: 0, sessionUsd: 0 },
    onboardingDone: false,
    lastSeenVersion: '',
  };
}
