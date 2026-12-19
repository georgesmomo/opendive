/**
 * E2E self-test of the native bridge, run in the PANEL webview when the app starts with
 * `OPENDIVE_SELFTEST=<output.json>` (see scripts/selftest.sh). Exercises the whole `Platform`
 * through the real Tauri commands, records pass/fail/skip + timings per check, writes the JSON
 * report through `selftest_finish` and exits the app.
 *
 * Coordination with the driving script: `selftest_log("REQUEST <what>")` lines on stderr ask the
 * script to act from outside (press a global shortcut, click the panel); the script answers with
 * real X11 input.
 */
import { defaultShortcuts, detectHostOs, type Platform } from '@opendive/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from './ipc';
import { previousWindow, restorePreviousFocus, shortcuts as shortcutHelpers, takeover } from './shell';

interface SelftestConfig {
  output: string;
  sseUrl?: string | null;
  input: boolean;
  zipPath: string;
  xtermTitle?: string | null;
  /** `OPENDIVE_SELFTEST_ONLY`: regex; checks whose name does not match are skipped. */
  only?: string | null;
}

type Status = 'pass' | 'fail' | 'skip';
interface CheckResult {
  name: string;
  status: Status;
  ms: number;
  detail?: unknown;
  error?: string;
}

class Skip extends Error {}
const skip = (why: string): never => {
  throw new Skip(why);
};
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Longest single check (the slowest waits for the driving script are 15 s, plus their native calls). */
const CHECK_TIMEOUT_MS = 45_000;
/**
 * Accelerator ("Ctrl+Alt+Escape") to the key spec the driving scripts press: xdotool on Linux
 * ("ctrl+alt+Escape"), e2e/cross-os/desk.py elsewhere (which lower-cases it).
 */
export function pressSpec(accelerator: string): string {
  const mods: Record<string, string> = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', super: 'super', meta: 'super', cmd: 'cmd', command: 'cmd' };
  const keys: Record<string, string> = { escape: 'Escape', esc: 'Escape', space: 'space' };
  return accelerator
    .split('+')
    .map((k) => mods[k.toLowerCase()] ?? keys[k.toLowerCase()] ?? k)
    .join('+');
}
const log = (line: string) => invoke('selftest_log', { line }).catch(() => undefined);
const errCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A not-yet-wired native area answers `not-available`: report it as skipped, not failed. */
async function native<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (errCode(e) === 'not-available') skip(errMsg(e));
    throw e;
  }
}

/** Mean luma (0-255) and share of pixels brighter than 16: tells a real capture from a black frame. */
function imageContent(img: HTMLImageElement): { meanLuma: number; nonBlackShare: number } | null {
  try {
    const w = Math.max(1, Math.round(img.naturalWidth / 4));
    const h = Math.max(1, Math.round(img.naturalHeight / 4));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let sum = 0;
    let bright = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      sum += l;
      if (l > 16) bright++;
    }
    const n = d.length / 4;
    return { meanLuma: Math.round((sum / n) * 10) / 10, nonBlackShare: Math.round((bright / n) * 1000) / 1000 };
  } catch {
    return null;
  }
}

async function decodeImage(mime: string, b64: string): Promise<{ width: number; height: number; content: ReturnType<typeof imageContent> }> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error(`cannot decode ${mime}`));
      img.src = url;
    });
    return { width: img.naturalWidth, height: img.naturalHeight, content: imageContent(img) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function maybeRunSelftest(p: Platform): Promise<void> {
  if (getCurrentWebviewWindow().label !== 'panel') return;
  let cfg: SelftestConfig | null;
  try {
    cfg = await invoke<SelftestConfig | null>('selftest_config');
  } catch {
    return; // already running (StrictMode double mount) or disabled
  }
  if (!cfg) return;
  await runSelftest(p, cfg);
}

async function runSelftest(p: Platform, cfg: SelftestConfig): Promise<void> {
  const results: CheckResult[] = [];
  const started = performance.now();
  const only = cfg.only ? new RegExp(cfg.only) : null;
  const check = async (name: string, fn: () => Promise<unknown>) => {
    const t0 = performance.now();
    try {
      if (only && !only.test(name)) skip('not selected (OPENDIVE_SELFTEST_ONLY)');
      // Every check has a deadline: a native call that never answers fails that check and the run
      // goes on (the app-wide OPENDIVE_SELFTEST_TIMEOUT is only the last resort).
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`check timed out after ${CHECK_TIMEOUT_MS / 1000} s`)), CHECK_TIMEOUT_MS);
      });
      const detail = await Promise.race([fn(), deadline]).finally(() => clearTimeout(timer));
      results.push({ name, status: 'pass', ms: Math.round(performance.now() - t0), detail });
    } catch (e) {
      const status: Status = e instanceof Skip ? 'skip' : 'fail';
      results.push({ name, status, ms: Math.round(performance.now() - t0), error: errMsg(e) });
    }
    const r = results[results.length - 1]!;
    void log(`${r.status.toUpperCase()} ${name} (${r.ms} ms)${r.error ? `: ${r.error}` : ''}`);
  };
  void log('start');

  // ── secrets ──
  await check('secrets.roundtrip', async () => {
    const backend = await p.secrets.backend();
    const name = `selftest-${Date.now()}`;
    await p.secrets.set(name, 'sk-selftest-ü');
    assert((await p.secrets.get(name)) === 'sk-selftest-ü', 'get after set');
    await p.secrets.delete(name);
    assert((await p.secrets.get(name)) === null, 'get after delete');
    return { backend };
  });
  await check('secrets.bad-name-error', async () => {
    try {
      await p.secrets.get('');
    } catch (e) {
      assert(errCode(e) === 'invalid-input' && errMsg(e).length > 5, `readable error, got ${errCode(e)} ${errMsg(e)}`);
      return { message: errMsg(e) };
    }
    throw new Error('expected an error');
  });

  // ── history ──
  await check('history.write-read', async () => {
    const sid = `selftest-${Date.now()}`;
    await p.history.upsertSession({ id: sid, startedAt: 1000, title: 'Self-test', mode: 'act', inputTokens: 1, outputTokens: 2 });
    await p.history.upsertSession({ id: sid, startedAt: 1000, endedAt: 2000, title: 'Self-test', mode: 'act', inputTokens: 3, outputTokens: 4, costUsd: 0.01 });
    await p.history.appendAudit({ at: 1500, sessionId: sid, kind: 'tool-call', summary: 'click', detail: { x: 1 } });
    await p.history.appendAudit({ at: 1600, sessionId: sid, kind: 'error', summary: 'oops' });
    const audit = await p.history.audit({ sessionId: sid });
    assert(audit.length === 2 && audit[0]!.summary === 'oops', `audit newest first: ${JSON.stringify(audit)}`);
    assert((audit[1]!.detail as { x: number }).x === 1, 'audit detail json');
    const sessions = await p.history.sessions({ limit: 10 });
    const s = sessions.find((x) => x.id === sid);
    assert(s && s.endedAt === 2000 && s.inputTokens === 3, 'session upserted');
    await p.history.clear();
    assert((await p.history.audit({})).length === 0, 'cleared');
    return { audit: audit.length, sessions: sessions.length };
  });

  // ── skills ──
  await check('skills.builtins', async () => {
    const list = await p.skillsFs.list();
    const builtins = list.filter((s) => s.source === 'builtin').map((s) => s.id);
    assert(builtins.length >= 1, 'no built-in skills found');
    assert(list.every((s) => s.skillMd.length > 0), 'every skill has SKILL.md content');
    return { builtins };
  });
  await check('skills.write-read-delete', async () => {
    const md = '---\nname: Selftest\ndescription: temp\n---\nhello';
    const e = await p.skillsFs.write('selftest-skill', md);
    assert(e.source === 'user' && e.skillMd === md, 'write returns entry');
    assert((await p.skillsFs.list()).some((s) => s.id === 'selftest-skill'), 'listed');
    let rejected = false;
    await p.skillsFs.write('../evil', 'x').catch(() => (rejected = true));
    assert(rejected, 'path traversal id rejected');
    await p.skillsFs.delete('selftest-skill');
    assert(!(await p.skillsFs.list()).some((s) => s.id === 'selftest-skill'), 'deleted');
    return { userDir: await p.skillsFs.userDir() };
  });
  await check('skills.import-zip', async () => {
    const ids = await p.skillsFs.import(cfg.zipPath);
    assert(ids.includes('selftest-zip-skill'), `imported ${ids}`);
    const entry = (await p.skillsFs.list()).find((s) => s.id === 'selftest-zip-skill');
    assert(entry, 'imported skill listed');
    assert(!entry.resources.includes('evil.sh'), 'scripts are never stored');
    assert((await p.skillsFs.readResource('selftest-zip-skill', 'ref/notes.md')) === 'zip resource ok', 'resource read');
    let rejected = false;
    await p.skillsFs.readResource('selftest-zip-skill', '../../secrets.json').catch(() => (rejected = true));
    assert(rejected, 'resource traversal rejected');
    await p.skillsFs.delete('selftest-zip-skill');
    return { ids, resources: entry.resources };
  });

  // ── system ──
  await check('system.os', async () => {
    const os = await p.system.os();
    assert(['linux', 'macos', 'windows'].includes(os.platform) && os.version, 'os info');
    return os;
  });
  await check('system.permissions', async () => {
    const perms = await p.system.permissions();
    assert(perms.length === 4, 'four permission kinds');
    return perms.map((x) => `${x.kind}:${x.state}`);
  });
  await check('system.open-permission-settings', async () => {
    // The "Open settings" button of the permissions step: must open the OS pane (the driving
    // script screenshots it). Linux has no per-permission pane in the sandbox.
    const os = await p.system.os();
    if (os.platform === 'linux') skip('no per-permission settings pane in the Linux sandbox');
    await p.system.openPermissionSettings('screen-capture');
    void log('REQUEST settings-pane-opened');
    // The driving script looks for the pane, screenshots it, closes it, clicks the target window,
    // then writes SETTINGS_DONE to the clipboard. Wait for that (30 s at most) instead of a fixed
    // time: on a slow runner its click landed in the middle of input.cursor-move.
    const SETTINGS_DONE = 'opendive-selftest-settings-done';
    let acknowledged = false;
    for (let i = 0; i < 120 && !acknowledged; i++) {
      await sleep(250);
      acknowledged = ((await p.system.readClipboard().catch(() => '')) ?? '').trim() === SETTINGS_DONE;
    }
    return { opened: 'screen-capture', scriptDone: acknowledged };
  });
  await check('system.clipboard', async () => {
    const text = `opendive selftest ${Date.now()} ✓`;
    await p.system.writeClipboard(text);
    const back = await p.system.readClipboard();
    assert(back === text, `clipboard read back ${JSON.stringify(back)}`);
  });
  await check('system.notify', async () => {
    try {
      await p.system.notify('OpenDive self-test', 'Notifications work.');
    } catch (e) {
      // Headless sandbox: no notification daemon on the private bus.
      if (/org\.freedesktop\.Notifications|ServiceUnknown|not provided|dbus/i.test(errMsg(e))) skip(`no notification service: ${errMsg(e)}`);
      throw e;
    }
  });
  await check('system.shortcuts', async () => {
    const res = await p.system.setShortcuts({ togglePanel: 'Ctrl+Alt+Shift+F9', pushToTalk: 'Ctrl+Alt+Shift+F10', bogus: 'Ctrl+NotAKey', empty: '' });
    assert(res.failed.length === 1 && res.failed[0] === 'bogus', `failed ids: ${res.failed}`);
    const status = await shortcutHelpers.status();
    // Real key press from outside (xdotool), both phases.
    const got: string[] = [];
    const un = p.system.onShortcut((id, phase) => got.push(`${id}:${phase}`));
    await sleep(200);
    void log('REQUEST shortcut ctrl+alt+shift+F10');
    // Up to 15 s: on the slow macOS CI runners the driving script's key press (System Events) can take seconds.
    for (let i = 0; i < 150 && !(got.includes('pushToTalk:pressed') && got.includes('pushToTalk:released')); i++) await sleep(100);
    un();
    await p.system.setShortcuts({});
    assert(got.includes('pushToTalk:pressed') && got.includes('pushToTalk:released'), `events: ${got.join(',') || 'none'}`);
    return { failed: res.failed, events: got, backends: status.backends };
  });
  // The default shortcuts of THIS system (they differ per OS, see defaultShortcuts) must all
  // register, and a real press of the default Stop shortcut must reach the app.
  await check('system.default-shortcuts', async () => {
    const os = detectHostOs();
    const d = defaultShortcuts(os);
    const wanted = { togglePanel: d.togglePanel, pushToTalk: d.pushToTalk, stop: d.stop };
    const res = await p.system.setShortcuts(wanted);
    if (res.failed.length) {
      await p.system.setShortcuts({});
      throw new Error(`${os}: could not register ${res.failed.map((id) => `${id} (${wanted[id as keyof typeof wanted]})`).join(', ')}`);
    }
    const got: string[] = [];
    const un = p.system.onShortcut((id, phase) => got.push(`${id}:${phase}`));
    await sleep(200);
    void log(`REQUEST shortcut ${pressSpec(d.stop)}`);
    for (let i = 0; i < 150 && !got.includes('stop:pressed'); i++) await sleep(100);
    un();
    await p.system.setShortcuts({});
    assert(got.includes('stop:pressed'), `${os}: ${d.stop} registered but its press was not received (events: ${got.join(',') || 'none'})`);
    return { os, registered: wanted, events: got };
  });

  // ── fetch (streaming) ──
  await check('fetch.sse-streaming', async () => {
    if (!cfg.sseUrl) skip('OPENDIVE_SELFTEST_SSE_URL not set');
    const t0 = performance.now();
    const res = await p.fetch(cfg.sseUrl!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'mock-model', stream: true, messages: [{ role: 'user', content: 'stream please' }] }),
    });
    assert(res.ok, `HTTP ${res.status}`);
    assert(res.body, 'no body stream');
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const arrivals: number[] = [];
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arrivals.push(Math.round(performance.now() - t0));
      text += dec.decode(value, { stream: true });
    }
    const events = text.split('\n').filter((l) => l.startsWith('data:')).length;
    const spread = arrivals.length ? arrivals[arrivals.length - 1]! - arrivals[0]! : 0;
    assert(text.includes('[DONE]'), 'stream ended with [DONE]');
    assert(arrivals.length >= 3 && spread >= 200, `body not streamed incrementally: ${arrivals.length} chunks over ${spread} ms`);
    return { chunks: arrivals.length, sseEvents: events, firstChunkMs: arrivals[0], lastChunkMs: arrivals[arrivals.length - 1] };
  });

  // ── screen ──
  let displays: Awaited<ReturnType<Platform['screen']['displays']>> = [];
  await check('screen.displays', async () => {
    displays = await native(p.screen.displays());
    assert(displays.length >= 1 && displays.some((d) => d.primary), 'at least one primary display');
    return displays.map((d) => `${d.name} ${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y} x${d.scaleFactor}`);
  });
  await check('screen.capture', async () => {
    const f = await native(p.screen.capture({ target: 'primary-screen', maxWidth: 960, format: 'jpeg', quality: 70, hideSelf: true }));
    const img = await decodeImage(f.mime, f.dataBase64);
    assert(img.width === f.width && img.height === f.height, `decoded ${img.width}x${img.height} vs ${f.width}x${f.height}`);
    assert(f.width <= 960 && f.width >= 100 && f.height >= 50, 'plausible size');
    const png = await native(p.screen.capture({ target: 'all-screens', maxWidth: 640, format: 'png', quality: 100 }));
    const pngImg = await decodeImage(png.mime, png.dataBase64);
    return {
      jpeg: `${f.width}x${f.height} ${Math.round((f.dataBase64.length * 3) / 4 / 1024)} KB`,
      png: `${png.width}x${png.height}`,
      screenRect: f.screenRect,
      change: f.changeRatio,
      content: img.content,
      pngContent: pngImg.content,
    };
  });
  await check('screen.probeChange', async () => {
    const r = await native(p.screen.probeChange('primary-screen'));
    assert(r >= 0 && r <= 1, `ratio ${r}`);
    return { ratio: r };
  });

  // ── input / apps ──
  await check('input.cursor-move', async () => {
    const d = displays.find((x) => x.primary) ?? displays[0];
    const target = { x: (d?.bounds.x ?? 0) + 321, y: (d?.bounds.y ?? 0) + 234 };
    await native(p.input.perform({ type: 'move', to: target }, { speed: 'instant' }));
    const pos = await native(p.input.cursorPosition());
    assert(Math.abs(pos.x - target.x) <= 1 && Math.abs(pos.y - target.y) <= 1, `cursor at ${JSON.stringify(pos)}`);
    return pos;
  });
  await check('apps.windows', async () => {
    const wins = await native(p.apps.windows());
    assert(Array.isArray(wins), 'array');
    const ours = wins.filter((w) => w.app === 'opendive');
    assert(ours.length >= 1, `OpenDive windows reported with app "opendive": ${wins.map((w) => `${w.app}:${w.title}`).join(', ')}`);
    return wins.slice(0, 8).map((w) => `${w.app}:${w.title}${w.focused ? ' *' : ''}`);
  });
  await check('focus.restore-previous', async () => {
    if (!cfg.xtermTitle) skip('no xterm started (OPENDIVE_SELFTEST_XTERM unset)');
    // Panel must be focused by a real click, then focus handed back to the xterm.
    // Wait for the click itself, not only for the focus: since 0.4.0 the panel is often focused
    // already, and a click landing after the hand-back took the keyboard back in the middle of
    // input.type-into-xterm ("keyboard focus changed while typing"). A first click the window
    // system swallows to activate the window never reaches the page: then wait 5 s, by which time
    // the click has landed anyway.
    const clicked = new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), 5000);
      window.addEventListener('pointerdown', () => { clearTimeout(t); resolve(true); }, { once: true, capture: true });
    });
    void log('REQUEST click-panel');
    const sawClick = await clicked;
    await sleep(sawClick ? 300 : 0);
    for (let i = 0; i < 50 && !document.hasFocus(); i++) await sleep(100);
    assert(document.hasFocus(), 'panel did not get focus from the click');
    const prev = await previousWindow();
    assert(prev && prev.title.includes(cfg.xtermTitle!), `previous window: ${JSON.stringify(prev)}`);
    const r = await restorePreviousFocus();
    assert(r.restored, `restore failed: ${JSON.stringify(r)}`);
    for (let i = 0; i < 20 && document.hasFocus(); i++) await sleep(50);
    if (document.hasFocus()) {
      let front: string | undefined;
      try {
        front = JSON.stringify(await p.apps.activeWindow());
      } catch (e) {
        front = `unknown (${errMsg(e)})`;
      }
      throw new Error(`panel still has focus (restore answered ${JSON.stringify(r)}; active window now ${front})`);
    }
    let active: string | undefined;
    try {
      active = (await p.apps.activeWindow())?.title;
    } catch {
      /* od-input pending */
    }
    if (active !== undefined) assert(active.includes(cfg.xtermTitle!), `active window is ${active}`);
    return { previous: prev, activeTitle: active, clickSeenByPage: sawClick };
  });
  await check('input.type-into-xterm', async () => {
    if (!cfg.input) skip('OPENDIVE_SELFTEST_INPUT != 1');
    if (!cfg.xtermTitle) skip('no xterm');
    await native(takeover.start()).catch(() => undefined);
    await native(p.input.perform({ type: 'type', text: 'echo opendive-typed > "$od_typed"' }));
    await native(p.input.perform({ type: 'key', combo: 'Enter' }));
    // `perform` resolves before the X server has delivered every event (od-input does not XSync):
    // give the xterm time before the app exits.
    await sleep(2000);
    await takeover.stop().catch(() => undefined);
    void log('REQUEST verify-typed');
    return { typed: true };
  });

  // ── a11y ──
  await check('a11y.snapshot', async () => {
    const ok = await native(p.a11y.available());
    if (!ok) skip('accessibility bus not available');
    const snap = await native(p.a11y.snapshot({ scope: 'screen', maxNodes: 200, interactiveOnly: false }));
    assert(Array.isArray(snap.nodes), 'nodes');
    return { nodes: snap.nodes.length, truncated: snap.truncated, window: snap.window?.title, roles: [...new Set(snap.nodes.map((n) => n.role))].slice(0, 12) };
  });

  // ── audio ──
  await check('audio.devices', async () => {
    const inputs = await native(p.audio.inputDevices());
    const outputs = await native(p.audio.outputDevices());
    return { inputs: inputs.map((d) => d.name), outputs: outputs.map((d) => d.name) };
  });
  await check('audio.local-models', async () => {
    const models = await native(p.audio.localModels());
    return models.map((m) => `${m.id}:${m.installed ? 'installed' : 'missing'}`);
  });

  // ── overlay ──
  await check('overlay.show-draw-clear', async () => {
    await p.overlay.setCursor({ x: 200, y: 200 }, { clicking: true, durationMs: 100 });
    await p.overlay.annotate([{ id: 'st', kind: 'box', rect: { x: 100, y: 100, width: 50, height: 40 }, label: 'selftest' }]);
    const g = await invoke<{ visible: boolean; width: number; scaleFactor: number }>('overlay_geometry');
    assert(g.visible && g.width > 0 && g.scaleFactor > 0, `overlay geometry ${JSON.stringify(g)}`);
    await p.overlay.clear();
    await p.overlay.setCursor(null);
    return g;
  });

  const failed = results.filter((r) => r.status === 'fail').length;
  const report = {
    ok: failed === 0,
    totalMs: Math.round(performance.now() - started),
    summary: {
      pass: results.filter((r) => r.status === 'pass').length,
      fail: failed,
      skip: results.filter((r) => r.status === 'skip').length,
    },
    checks: results,
  };
  void log(`done: ${JSON.stringify(report.summary)}`);
  await invoke('selftest_finish', { report });
}
