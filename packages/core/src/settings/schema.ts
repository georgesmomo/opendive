/**
 * zod schema of the `Settings` contract (contracts/settings.ts). The compile-time assertion at the
 * bottom breaks the typecheck as soon as the schema and the contract type drift apart.
 */
import { z } from 'zod';
import type { Settings } from '../contracts/settings';
import { languageInfo } from '../i18n/languages';

export const SETTINGS_VERSION = 1 as const;

const providerKind = z.enum([
  'openai', 'anthropic', 'google', 'deepseek', 'openrouter', 'ollama', 'lmstudio',
  'mistral', 'xai', 'groq', 'together', 'fireworks', 'cerebras', 'perplexity',
  'azure-openai', 'bedrock', 'vertex',
  'elevenlabs', 'deepgram', 'cartesia',
  'openai-compatible', 'local',
]);

const stringRecord = z.record(z.string(), z.string());

export const providerConfigSchema = z.object({
  id: z.string().min(1),
  kind: providerKind,
  label: z.string(),
  enabled: z.boolean(),
  baseUrl: z.string().optional(),
  apiKeyRef: z.string().optional(),
  headers: stringRecord.optional(),
  extra: stringRecord.optional(),
});

const reasoningEffort = z.enum(['none', 'low', 'medium', 'high']);

export const modelBindingSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: reasoningEffort.optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});

const sttBinding = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  language: z.string().optional(),
});

const ttsBinding = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  voice: z.string().optional(),
  speed: z.number().positive().optional(),
});

const rolesSchema = z.object({
  orchestrator: modelBindingSchema.nullable(),
  vision: modelBindingSchema.nullable(),
  fast: modelBindingSchema.nullable(),
  realtime: modelBindingSchema.nullable(),
  stt: sttBinding.nullable(),
  tts: ttsBinding.nullable(),
  fallbacks: z
    .object({
      orchestrator: z.array(modelBindingSchema).optional(),
      vision: z.array(modelBindingSchema).optional(),
      fast: z.array(modelBindingSchema).optional(),
    })
    .optional(),
});

const captureTarget = z.union([
  z.enum(['active-window', 'primary-screen', 'all-screens']),
  z.object({ display: z.number().int().min(0) }),
]);

const captureSchema = z.object({
  mode: z.enum(['capture', 'video']),
  strategy: z.enum(['adaptive', 'fixed', 'on-demand']),
  minIntervalMs: z.number().int().min(0),
  maxIntervalMs: z.number().int().min(0),
  fixedIntervalMs: z.number().int().min(100),
  changeThreshold: z.number().min(0).max(1),
  target: captureTarget,
  maxWidth: z.number().int().min(160).max(8192),
  format: z.enum(['jpeg', 'webp', 'png']),
  quality: z.number().int().min(1).max(100),
  video: z.object({
    fps: z.number().min(0.1).max(30),
    autoOffIdleSec: z.number().int().min(0),
    costWarningAcknowledged: z.boolean(),
  }),
});

const perceptionSchema = z.object({
  accessibilityTree: z.boolean(),
  setOfMarks: z.boolean(),
  maxNodes: z.number().int().min(1).max(5000),
});

const voiceSchema = z.object({
  enabled: z.boolean(),
  engine: z.enum(['pipeline', 'realtime']),
  trigger: z.enum(['push-to-talk', 'hands-free', 'wake-word']),
  wakePhrase: z.string(),
  language: z.string().min(1),
  languageSet: z.boolean().optional(),
  speakResponses: z.boolean(),
  bargeIn: z.boolean(),
  bargeInSet: z.boolean().optional(),
  alwaysSpeak: z.boolean().optional(),
  inputDeviceId: z.string().optional(),
  outputDeviceId: z.string().optional(),
  endOfSpeechMs: z.number().int().min(100).max(10_000),
  isolation: z.enum(['off', 'light', 'standard', 'strict', 'max']).optional(),
  duringTask: z.enum(['commands', 'steer']).optional(),
  duringTaskSet: z.boolean().optional(),
  replyAloud: z.boolean().optional(),
  micMuted: z.boolean().optional(),
  muteWhileWorking: z.boolean().optional(),
});

export const sensitiveKinds = [
  'send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings',
] as const;

export const autonomyLevels = ['supervised', 'semi', 'full'] as const;

const fullAutopilotSchema = z.object({
  acknowledged: z.boolean(),
  scope: z.enum(['task', 'conversation', 'until-off']),
  autoReturnMinutes: z.number().int().min(0).max(24 * 60),
  keepBlockList: z.boolean(),
  questions: z.enum(['decide', 'ask']),
  since: z.number().optional(),
  conversationId: z.string().max(128).optional(),
});

const safetySchema = z.object({
  confirm: z.enum(['always', 'sensitive', 'never']),
  autonomy: z.enum(autonomyLevels).optional(),
  fullAutopilot: fullAutopilotSchema.optional(),
  alwaysAllow: z.array(z.string().max(64)).optional(),
  skillsMayRaise: z.boolean().optional(),
  sensitiveKinds: z.array(z.enum(sensitiveKinds)),
  appPolicy: z.enum(['blocklist', 'allowlist']),
  allowedApps: z.array(z.string()),
  blockedApps: z.array(z.string()),
  pauseOnUserInput: z.boolean(),
  takeoverAutoResume: z.boolean().optional(),
  maxStepsPerTask: z.number().int().min(1).max(1000),
  allowShell: z.boolean(),
});

const shortcutsSchema = z.object({
  togglePanel: z.string(),
  pushToTalk: z.string(),
  stop: z.string(),
  toggleVoiceText: z.string(),
  cycleMode: z.string(),
  openSettings: z.string(),
  doubleEscapeStops: z.boolean(),
});

export const settingsSchema = z.object({
  version: z.literal(SETTINGS_VERSION),
  general: z.object({
    language: z.string().refine((v) => v === 'system' || languageInfo(v) !== undefined, { message: 'not a registered language (i18n/languages.json)' }),
    languageSet: z.boolean().optional(),
    theme: z.enum(['system', 'light', 'dark']),
    launchAtLogin: z.boolean(),
    window: z.object({
      alwaysOnTop: z.boolean(),
      showInTaskbar: z.boolean(),
    }),
    defaultMode: z.enum(['act', 'guide', 'ask']),
    telemetry: z.literal(false),
  }),
  providers: z.array(providerConfigSchema),
  roles: rolesSchema,
  capture: captureSchema,
  perception: perceptionSchema,
  voice: voiceSchema,
  speed: z.object({
    model: z.enum(['default', 'fast']),
    cursor: z.enum(['deliberate', 'balanced', 'fast', 'instant']),
  }),
  safety: safetySchema,
  shortcuts: shortcutsSchema,
  instructions: z.string(),
  skills: z.object({
    disabled: z.array(z.string()),
    hotkeys: stringRecord,
  }),
  budget: z.object({
    dailyUsd: z.number().min(0),
    sessionUsd: z.number().min(0),
  }),
  onboardingDone: z.boolean(),
  lastSeenVersion: z.string().max(64),
});

// ── drift guard: schema output and contract type must be mutually assignable ──
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type _SettingsSchemaMatchesContract = Assert<Mutual<z.infer<typeof settingsSchema>, Settings>>;
