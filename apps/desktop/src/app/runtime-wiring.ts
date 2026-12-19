/**
 * THE one file that wires the agent brain (`@opendive/core`) into the app. Everything else in
 * src/ only sees the `AppRuntime` interface (runtime.ts).
 *
 *  - LlmRouter        createLlmRouter
 *  - SkillRegistry    createSkillRegistry
 *  - AgentSession     createAgentSession
 *  - VoiceController  createVoiceController (packages/core/src/voice): pipeline engine. The realtime
 *                     engine is not implemented in core yet; `voice.start()` then reports an error
 *                     that the panel shows as a notice.
 */
import type { Platform } from '@opendive/core';
import type { AppRuntime } from './runtime';
import { isTauri } from './window-kind';
import type { SettingsStore } from '@/settings/store';

/** Notes for the model about the desktop session; '' when there is nothing special (X11, macOS…). */
async function loadPlatformNotes(): Promise<string> {
  if (!isTauri()) return '';
  try {
    const { osInfo } = await import('@/platform/tauri');
    const os = await osInfo();
    if (os.nativeBackend !== 'gnome-wayland') return '';
    return [
      'ENVIRONMENT NOTES (GNOME Wayland desktop, added by OpenDive):',
      '- Screenshots always show the whole primary screen; coordinates are pixels of that screenshot.',
      '- The small OpenDive panel (a floating bar with a text box, near the top) and OpenDive\'s cursor/highlight overlay may be visible in screenshots: ignore them, never click or type into them.',
      '- The active window is unknown to you. Before typing text or pressing keys, always click inside the target window/field first so it has the keyboard focus.',
      '- Characters the keyboard layout cannot type may be pasted through the clipboard (this replaces the clipboard content and does not work in terminals).',
      '- The window list is not available (focusing a window by name does not work): start apps with open_app, switch between visible windows by clicking them.',
      '- The OpenDive panel stays on top and can hide part of a page: read_page reads the page text whatever is covered, and activate_item follows a link without coordinates.',
    ].join('\n');
  } catch (e) {
    console.warn('[runtime] could not read the OS info', e);
    return '';
  }
}

/**
 * Keyboard actions are blocked while an OpenDive window is active: give the focus back to the
 * application that was active before the panel. No-op outside the app; never throws.
 */
async function restoreFocus(): Promise<void> {
  if (!isTauri()) return;
  try {
    const { restorePreviousFocus } = await import('@/platform/tauri');
    await restorePreviousFocus();
  } catch (e) {
    console.warn('[runtime] could not restore the previous focus', e);
  }
}

export async function createRealRuntime({ platform, settings }: { platform: Platform; settings: SettingsStore }): Promise<AppRuntime> {
  const [{ createLlmRouter }, { createSkillRegistry }, { createAgentSession, createCanvasAnnotator }, voiceMod] = await Promise.all([
    import('@opendive/core/llm'),
    import('@opendive/core/skills'),
    import('@opendive/core/agent'),
    import('@opendive/core/voice'),
  ]);
  const getSettings = () => settings.getState().settings;

  const router = createLlmRouter({
    getProviders: () => getSettings().providers,
    secrets: platform.secrets,
    fetch: platform.fetch,
  });

  const skills = createSkillRegistry({ fs: platform.skillsFs, getSettings });
  await skills.reload().catch((e) => console.warn('[runtime] skills could not be loaded', e));

  // Platform notes appended to the user's standing instructions for the agent only (never saved):
  // what the model must know about the session (GNOME Wayland limits).
  const platformNotes = await loadPlatformNotes();
  let notedBase: ReturnType<typeof getSettings> | undefined;
  let noted: ReturnType<typeof getSettings> | undefined;
  const getAgentSettings = () => {
    const s = getSettings();
    if (!platformNotes) return s;
    if (s !== notedBase) {
      notedBase = s;
      const own = s.instructions?.trim() ? `${s.instructions}\n\n` : '';
      noted = { ...s, instructions: `${own}${platformNotes}` };
    }
    return noted!;
  };

  const session = createAgentSession({
    platform,
    router,
    getSettings: getAgentSettings,
    skills,
    annotator: createCanvasAnnotator(),
    options: { initialMode: getSettings().general.defaultMode },
    // Agent warnings and errors also go to the app's log file (messages only, no screen content).
    logger: {
      warn: (m, d) => { console.warn('[agent]', m, d); platform.system.log?.('warn', 'agent', `${m}${d instanceof Error ? `: ${d.message}` : ''}`); },
      error: (m, d) => { console.error('[agent]', m, d); platform.system.log?.('error', 'agent', `${m}${d instanceof Error ? `: ${d.message}` : ''}`); },
    },
  });

  // A voice request is a task like a typed one: hand the focus back to the previous app first
  // (the user just clicked the panel's mic button), exactly as the panel does before `send`.
  const voiceSession = new Proxy(session, {
    get(target, prop, receiver) {
      if (prop === 'send') {
        return async (...args: Parameters<typeof session.send>) => {
          await restoreFocus();
          return target.send(...args);
        };
      }
      const v: unknown = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });

  const voice = voiceMod.createVoiceController({
    platform,
    session: voiceSession,
    getSettings,
    // The panel controller also calls `voice.refresh()`; this keeps the controller in sync even
    // when only the settings window is open.
    onSettingsChange: (cb) => settings.subscribe((s, prev) => (s.settings.voice !== prev.settings.voice ? cb() : undefined)),
  });

  // Voice phases and errors → the app log (never audio, never transcript text: lengths only).
  // Meter values (0..1, ~10 Hz) summarised per state: proves the level meter follows the voice.
  let lvMax = 0;
  let lvSum = 0;
  let lvN = 0;
  let acN = 0;
  let acVoice = 0;
  const unsubVoiceLog = isTauri()
    ? voice.on((e) => {
        if (e.type === 'level') {
          lvMax = Math.max(lvMax, e.level);
          lvSum += e.level;
          lvN++;
          return;
        }
        if (e.type === 'activity') {
          // voice isolation meter: counted per state (how much was taken for near voice)
          acN++;
          if (e.activity.speech) acVoice++;
          return;
        }
        if (e.type === 'partial') return;
        const iso = acN ? `; isolation ${getSettings().voice.isolation ?? 'standard'}: ${acVoice} of ${acN} meter periods taken for near voice` : '';
        const levels = (lvN ? `; meter since the last state: max ${lvMax.toFixed(2)}, mean ${(lvSum / lvN).toFixed(2)} over ${lvN} values` : '') + iso;
        if (e.type === 'state') {
          lvMax = 0;
          lvSum = 0;
          lvN = 0;
          acN = 0;
          acVoice = 0;
        }
        void import('@/platform/tauri/diagnostics')
          .then(({ diagLog }) => {
            if (e.type === 'state') {
              const v = getSettings().voice;
              diagLog('info', 'voice', `state ${e.state} (trigger ${v.trigger}, stt ${getSettings().roles.stt?.providerId ?? 'local'}:${getSettings().roles.stt?.model ?? '-'})${levels}`);
            } else if (e.type === 'error') diagLog('warn', 'voice', `error ${e.code ?? '?'}: ${e.message}`);
            else if (e.type === 'final') diagLog('info', 'voice', `transcript received (${e.text.length} chars)`);
            else if (e.type === 'utterance') {
              const u = e.info;
              diagLog(
                'info',
                'voice',
                `utterance ${u.source}: ${u.durationMs} ms @ ${u.sampleRate} Hz, rms ${u.rmsDbfs} dBFS, peak ${u.peakDbfs} dBFS, voice ${u.speechDbfs} dBFS over noise ${u.noiseDbfs} dBFS (${u.activeMs} ms active, ${u.voicedMs} ms voiced${u.clippedMs ? `, ${u.clippedMs} ms at full scale ignored` : ''}), gain +${u.gainDb} dB, ${u.sent ? `sent to STT ${u.sttModel ?? '?'} language ${u.language ?? 'auto-detect'}` : 'NOT sent (no voice in it)'}${u.isolation ? `; isolation ${u.isolation.isolation}: near voice ${u.isolation.voicedMs} ms at ${u.isolation.voiceDbfs} dBFS, snr ${u.isolation.snrDb} dB, voice prob ${u.isolation.voiceProb}` : ''}`,
              );
            } else if (e.type === 'ignored') {
              // never the text: its length only
              diagLog('info', 'voice', `ignored ${e.reason}${e.text !== undefined ? ` (transcript ${e.text.length} chars)` : ''}${e.detail ? `: ${e.detail}` : ''} (agent ${session.status})`);
            } else if (e.type === 'task-command') diagLog('info', 'voice', `task command ${e.command} (agent ${session.status})`);
            else if (e.type === 'notice') diagLog('warn', 'voice', `notice ${e.code}: ${e.message}`);
            else if (e.type === 'conversation') {
              const v = getSettings().voice;
              diagLog('info', 'voice', `conversation ${e.active ? 'on' : 'off'}${e.muted ? (e.autoMuted ? ' (muted while the agent works)' : ' (muted)') : ''}${e.reason ? ` reason ${e.reason}` : ''} (barge-in ${v.bargeIn ? 'on: mic open while speaking' : 'off: half-duplex'}; spoken answers ${v.replyAloud === false ? 'off' : 'on'}; during a task ${v.duringTask ?? 'steer'})`);
            }
            else diagLog('info', 'voice', e.type);
          })
          .catch(() => undefined);
      })
    : () => {};

  // Wayland: the panel must not hold the keyboard focus while the agent acts (see focus.rs);
  // also lets the GNOME screen-sharing session close when idle. No-op on X11 / outside the app.
  let wasActing = false;
  const unsubFocus = isTauri()
    ? session.on((e) => {
        if (e.type !== 'status') return;
        const acting = e.status === 'acting' || e.status === 'thinking';
        if (acting === wasActing) return;
        wasActing = acting;
        void import('@/platform/tauri').then((m) => m.taskFocus(acting)).catch(() => undefined);
      })
    : () => {};

  // Reload skills whenever the settings window changes them (enable/disable, hotkeys).
  const unsub = settings.subscribe((s, prev) => {
    if (s.settings.skills !== prev.settings.skills) void skills.reload().catch(() => undefined);
  });

  return {
    platform,
    router,
    skills,
    session,
    voice,
    beforeTask: restoreFocus,
    async dispose() {
      unsub();
      unsubFocus();
      unsubVoiceLog();
      await voice.stop().catch(() => undefined);
      await session.dispose();
    },
  };
}
