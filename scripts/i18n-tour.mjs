#!/usr/bin/env node
// Translation preview and checks without a build: every screen of the panel (demo runtime) and every
// Settings page, for each given language, in headless Chrome against the vite dev server.
//
//   npm run dev -w @opendive/desktop -- --host 127.0.0.1 --port 1493 --strictPort &
//   node scripts/i18n-tour.mjs --out ~/.cache/opendive/i18n-tour es de ja ar
//
// For each language: <out>/<code>/*.png and <out>/<code>/report.json with what a script can see:
//  - raw keys ("panel.status.idle", "{{count}}") in visible text;
//  - English leftovers: visible text equal to an English string that the language translates differently;
//  - cut text: an element whose text is wider than its box while it clips or ellipsizes, and any
//    horizontal page overflow;
//  - in the panel's status row: whether the status label, the step line and Stop fit at 440 px.
// Missing glyphs and wording are for a human looking at the PNGs (docs/TRANSLATING.md).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const base = opt('base', 'http://127.0.0.1:1493/');
const out = opt('out', join(homedir(), '.cache/opendive/i18n-tour'));
const port = Number(opt('port', '19533'));
const only = opt('only', ''); // comma list of shot-name prefixes (panel, settings)
const LOCALES = fileURLToPath(new URL('../apps/desktop/src/locales/', import.meta.url));
const langs = args.length ? args : readdirSync(LOCALES);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── strings on disk: English leftovers ──
function values(o, acc = []) {
  if (typeof o === 'string') acc.push(o);
  else if (o && typeof o === 'object') for (const v of Object.values(o)) values(v, acc);
  return acc;
}
const readNs = (lang) => {
  const all = [];
  for (const f of readdirSync(join(LOCALES, lang))) if (f !== 'voice.json') values(JSON.parse(readFileSync(join(LOCALES, lang, f), 'utf8')), all);
  return all;
};
const enValues = new Set(readNs('en').filter((s) => !/\{\{|\$t\(|<\d/.test(s) && /\p{L}{3}/u.test(s)));

// ── Chrome ──
const profile = join(out, '.chrome-profile');
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-allow-origins=*', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--lang=en-US', 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => chrome.kill());
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const t = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const p = t.find((x) => x.type === 'page');
    if (p) ws = new WebSocket(p.webSocketDebuggerUrl);
  } catch {
    await sleep(500);
  }
}
if (!ws) throw new Error('chrome did not start');
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d);
    pending.delete(d.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const js = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description ?? '') };
  return r.result?.result?.value;
};
const view = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const go = async (url, wait = 1800) => {
  await send('Page.navigate', { url });
  await sleep(wait);
};
await send('Page.enable');

// ── checks run in the page ──
const CHECK = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n.textContent.trim();
    if (!t || !n.parentElement || !vis(n.parentElement) || n.parentElement.closest('[aria-hidden=true], .invisible, script, style')) continue;
    texts.push(t);
  }
  for (const el of document.querySelectorAll('[aria-label], [placeholder], [title]')) {
    if (!vis(el)) continue;
    for (const a of ['aria-label', 'placeholder', 'title']) { const v = el.getAttribute(a); if (v) texts.push(v.trim()); }
  }
  const raw = texts.filter((t) => /^[a-z][a-zA-Z0-9]*(\\.[a-zA-Z0-9_-]+){1,}$/.test(t) || /\\{\\{|\\$t\\(/.test(t));
  const cut = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || !el.childNodes.length || el.closest('[aria-hidden=true], .invisible, .sr-only') || el.clientWidth <= 2) continue;
    const s = getComputedStyle(el);
    const clips = s.textOverflow === 'ellipsis' || s.overflowX === 'hidden' || s.overflowX === 'clip';
    if (!clips) continue;
    const own = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    if (!own) continue;
    if (el.scrollWidth > el.clientWidth + 1) cut.push({ text: el.textContent.trim().slice(0, 80), box: el.clientWidth, need: el.scrollWidth });
    else if (s.webkitLineClamp && s.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 1) cut.push({ text: el.textContent.trim().slice(0, 80), box: el.clientHeight, need: el.scrollHeight, lines: true });
  }
  const pageOverflow = document.documentElement.scrollWidth > innerWidth + 1 ? document.documentElement.scrollWidth - innerWidth : 0;
  let status = null;
  const pill = document.querySelector('[role=status][data-status]');
  if (pill) {
    const label = pill.querySelector('[data-testid=status-label]');
    const stop = document.querySelector('[data-testid=stop-button]');
    const prog = document.querySelector('[data-testid=run-progress]');
    status = {
      status: pill.dataset.status,
      label: label?.textContent, labelFits: label ? label.scrollWidth <= label.clientWidth + 1 && pill.scrollWidth <= pill.clientWidth + 1 : null,
      stop: stop?.textContent?.trim() ?? null, stopFits: stop ? stop.scrollWidth <= stop.clientWidth + 1 : null,
      progress: prog ? (prog.querySelector('[data-shown]')?.textContent ?? '').replace(/[\\u2066-\\u2069]/g, '') : null, progressFull: prog?.getAttribute('aria-label')?.replace(/[\\u2066-\\u2069]/g, '') ?? null,
      rowFits: pill.parentElement.scrollWidth <= pill.parentElement.clientWidth + 1,
    };
  }
  return { texts: [...new Set(texts)], raw, cut, pageOverflow, status, dir: document.documentElement.dir, lang: document.documentElement.lang };
})()`;

async function capture(dir, name, report, langValues) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(dir, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  const c = await js(CHECK);
  if (!c || c.error) {
    report.shots[name] = { error: c?.error ?? 'no result' };
    return c;
  }
  const leftovers = c.texts.filter((t) => enValues.has(t) && !langValues.has(t));
  report.shots[name] = { raw: c.raw, leftovers, cut: c.cut, pageOverflow: c.pageOverflow, status: c.status, dir: c.dir, lang: c.lang };
  console.log(`  ${name}: raw ${c.raw.length}, leftovers ${leftovers.length}, cut ${c.cut.length}${c.pageOverflow ? `, page overflow ${c.pageOverflow}px` : ''}${c.status ? `, status ${c.status.status} "${c.status.label}" fits=${c.status.labelFits} stop=${c.status.stopFits} row=${c.status.rowFits} progress="${c.status.progress}"` : ''}`);
  return c;
}

/** Show the conversation when the panel is collapsed (its chevron points down). */
const expand = async () => {
  if (await js(`(() => { const b = document.querySelector('[data-testid=collapse-button]'); if (b && b.querySelector('svg.lucide-chevron-down')) { b.click(); return true } return false })()`)) await sleep(700);
};
const click = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true })()`);
const want = (n) => !only || only.split(',').some((p) => n.startsWith(p));

for (const lang of langs) {
  const dir = join(out, lang);
  mkdirSync(dir, { recursive: true });
  const langValues = new Set(readNs(lang));
  const report = { lang, shots: {} };
  console.log(`== ${lang}`);
  const seed = (extra = {}) => {
    const s = {
      general: { language: lang, languageSet: true },
      onboardingDone: true,
      voice: { enabled: true },
      providers: [{ id: 'demo', kind: 'openai-compatible', label: 'Demo', enabled: true }],
      roles: { orchestrator: { providerId: 'demo', model: 'demo-orchestrator' }, stt: { providerId: 'demo', model: 'demo-stt' }, tts: { providerId: 'demo', model: 'demo-tts' } },
      ...extra,
    };
    return js(`localStorage.clear(); localStorage.setItem('opendive.i18n.showIncomplete', '1'); localStorage.setItem('opendive.settings.v1', ${JSON.stringify(JSON.stringify(s))}); 1`);
  };
  await view(440, 684);
  await go(`${base}?window=panel&demo=idle`, 800);
  await seed();

  if (want('panel')) {
    for (const [name, demo] of [['panel-01-welcome-no-model', 'empty'], ['panel-02-idle', 'idle'], ['panel-07-done', 'done'], ['panel-08-confirm', 'confirm'], ['panel-09-takeover', 'takeover'], ['panel-10-error', 'error']]) {
      await seed();
      await go(`${base}?window=panel&demo=${demo}`);
      await expand();
      await capture(dir, name, report, langValues);
    }
    // a whole task of the interactive demo: running, question, confirmation, done
    await seed();
    await go(`${base}?window=panel&demo=story`);
    await js(`(() => { const t = document.querySelector('textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, 'Reply to Sarah'); t.dispatchEvent(new Event('input', { bubbles: true })); t.focus(); return 1 })()`);
    await sleep(200);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    const seen = new Set();
    for (let i = 0; i < 150; i++) {
      const st = await js(`document.querySelector('[role=status][data-status]')?.dataset.status ?? ''`);
      const calls = await js(`document.querySelector('[data-testid=run-progress]')?.getAttribute('aria-label') ?? ''`);
      if (st === 'acting' && !seen.has('acting') && calls) {
        seen.add('acting');
        await sleep(300);
        await capture(dir, 'panel-03-running', report, langValues);
      } else if (st === 'awaiting-user' && !seen.has('q')) {
        seen.add('q');
        await sleep(1200);
        await capture(dir, 'panel-04-running-question', report, langValues);
        await js(`(() => { const b = document.querySelector('[data-testid=question-card] [role=group] button'); b?.click(); return !!b })()`);
      } else if (st === 'awaiting-confirmation' && !seen.has('c')) {
        seen.add('c');
        await sleep(1200);
        await capture(dir, 'panel-05-running-confirm', report, langValues);
        await js(`(() => { const b = document.querySelector('[data-testid=confirmation-card] button'); b?.click(); return !!b })()`);
      } else if (st === 'idle' && seen.has('c') && !seen.has('done')) {
        seen.add('done');
        await sleep(800);
        await capture(dir, 'panel-06-story-done', report, langValues);
        break;
      }
      await sleep(200);
    }
    // voice strip: listening, speaking, muted
    for (const v of ['listening', 'speaking', 'muted']) {
      await seed();
      await go(`${base}?window=panel&demo=done&demoVoice=${v}`);
      if (process.env.TOUR_DEBUG) console.log(await js(`(localStorage.getItem('opendive.settings.v1') || '').slice(0, 400)`));
      await click('[data-testid=voice-mode-button]');
      await sleep(900);
      await capture(dir, `panel-11-voice-${v}`, report, langValues);
    }
    // collapsed bar after a task
    await seed();
    await go(`${base}?window=panel&demo=done`);
    await expand();
    await click('[data-testid=collapse-button]');
    await sleep(700);
    await capture(dir, 'panel-14-collapsed', report, langValues);
  }

  if (want('settings')) {
    await view(980, 700);
    const pages = ['general', 'providers', 'models', 'capture', 'voice', 'shortcuts', 'safety', 'skills', 'instructions', 'history', 'about'];
    for (const p of pages) {
      await seed();
      await go(`${base}?window=settings&page=${p}`, 1500);
      await capture(dir, `settings-${p}`, report, langValues);
      // long pages: the rest, scrolled
      const more = await js(`(() => { const m = [...document.querySelectorAll('main, [data-settings-scroll], .od-scroll')].find((e) => e.scrollHeight > e.clientHeight + 40); if (!m) return 0; m.scrollTop = m.clientHeight - 60; return m.scrollHeight - m.clientHeight })()`);
      for (let k = 1; more > 0 && k <= 4; k++) {
        await sleep(300);
        await capture(dir, `settings-${p}-${k + 1}`, report, langValues);
        const left = await js(`(() => { const m = [...document.querySelectorAll('main, [data-settings-scroll], .od-scroll')].find((e) => e.scrollHeight > e.clientHeight + 40); if (!m) return 0; const before = m.scrollTop; m.scrollTop += m.clientHeight - 60; return m.scrollTop - before })()`);
        if (!left) break;
      }
    }
    // the language list, open
    await seed();
    await go(`${base}?window=settings&page=general`, 1500);
    await click('[data-testid=language-picker]');
    await sleep(600);
    await capture(dir, 'settings-general-language-list', report, langValues);
    // first-run wizard: first two steps
    await seed({ onboardingDone: false });
    await go(`${base}?window=settings&page=get-started`, 1500);
    await capture(dir, 'settings-wizard-1', report, langValues);
    await click('[data-testid=wizard-next]');
    await sleep(900);
    await capture(dir, 'settings-wizard-2', report, langValues);
  }
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 1));
}
ws.close();
chrome.kill();
await sleep(1500);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  /* Chrome still closing: left for the next run, which removes it first */
}
process.exit(0);
