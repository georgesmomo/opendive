/**
 * The app runtime: ONE object, created only in the PANEL window (the panel webview hosts the agent
 * brain and stays alive while hidden). The overlay and settings windows never create one; they talk
 * to the panel through the bus (src/app/bus.ts) and to persistence through the settings store.
 *
 *   createRuntime({ settings })
 *     ├─ demo?  -> runtime-demo.ts   scripted AgentEvents, no LLM, no native layer
 *     └─ real   -> runtime-wiring.ts the ONLY file that touches createAgentSession / router / registry
 *
 * To finish the integration, read runtime-wiring.ts (search for TODO(integration)).
 */
import type { AgentSession, LlmRouter, Platform, SkillRegistry, VoiceController } from '@opendive/core';
import { isTauri } from './window-kind';
import { hasConfiguredModel } from './model-status';
import type { SettingsStore } from '@/settings/store';

export type DemoScenario =
  | 'story'
  | 'idle'
  | 'empty'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'acting'
  | 'speaking'
  | 'confirm'
  | 'question'
  | 'choices'
  | 'takeover'
  | 'blocked'
  | 'error'
  | 'done'
  | 'video'
  | 'long';

export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  'story', 'idle', 'empty', 'listening', 'transcribing', 'thinking', 'acting', 'speaking', 'confirm',
  'question', 'choices', 'takeover', 'blocked', 'error', 'done', 'video', 'long',
];

export interface DemoControl {
  readonly scenario: DemoScenario;
  /** Reset the session and jump to a scripted state (or restart the interactive story). */
  play(scenario: DemoScenario): Promise<void>;
}

export interface AppRuntime {
  readonly platform: Platform;
  readonly router: LlmRouter;
  readonly skills: SkillRegistry;
  readonly session: AgentSession;
  /** Not implemented anywhere yet: always tolerate `undefined`. */
  readonly voice?: VoiceController;
  /** Present only for the demo runtime. */
  readonly demo?: DemoControl;
  /**
   * Called by the panel right before every `session.send(...)` from the UI. The agent's keyboard
   * actions are blocked while an OpenDive window is active, so the integration implements this as
   * "give focus back to the app that was active before the panel". Never throws.
   */
  beforeTask(): Promise<void>;
  dispose(): Promise<void>;
}

export interface RuntimeOptions {
  settings: SettingsStore;
  /** Defaults to `window.location.search`. */
  search?: string;
  /** Override the platform (tests). */
  platform?: Platform;
}

export type RuntimeKind = { kind: 'real' } | { kind: 'demo'; scenario: DemoScenario };

/**
 * `?demo=1|<scenario>` forces the demo, `?demo=0` forces the real runtime. Otherwise: real inside
 * Tauri; in a plain browser, demo as long as no model is configured.
 */
export function pickRuntimeKind(search: string, configured: boolean, tauri: boolean): RuntimeKind {
  const raw = new URLSearchParams(search).get('demo');
  if (raw === '0' || raw === 'false') return { kind: 'real' };
  if (raw !== null) {
    const scenario = (DEMO_SCENARIOS as readonly string[]).includes(raw) ? (raw as DemoScenario) : 'story';
    return { kind: 'demo', scenario };
  }
  if (tauri || configured) return { kind: 'real' };
  return { kind: 'demo', scenario: 'story' };
}

export async function createRuntime(opts: RuntimeOptions): Promise<AppRuntime> {
  const search = opts.search ?? window.location.search;
  const platform = opts.platform ?? (await (await import('@/platform')).getPlatform());
  const configured = hasConfiguredModel(opts.settings.getState().settings);
  const pick = pickRuntimeKind(search, configured, isTauri());
  if (pick.kind === 'demo') {
    const { createDemoRuntime } = await import('./runtime-demo');
    return createDemoRuntime({ platform, settings: opts.settings, scenario: pick.scenario });
  }
  const { createRealRuntime } = await import('./runtime-wiring');
  return createRealRuntime({ platform, settings: opts.settings });
}
