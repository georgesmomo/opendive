"""Native self-test of the built app on a Windows or macOS desktop (CI runner), the counterpart of
scripts/selftest.sh (Linux, X11 sandbox).

  python e2e/cross-os/selftest.py <opendive executable> <out dir>

1. starts the mock LLM (SSE streaming target) and a plain text target window (target_window.py);
2. runs the app with OPENDIVE_SELFTEST=<out>/report.json and OPENDIVE_SELFTEST_INPUT=1: the panel
   webview exercises the whole Platform over the real Tauri commands (selftest.ts) and asks, with
   "[selftest] REQUEST ..." lines on stderr, for outside actions this script performs with real
   input (global shortcut key press, click on the panel);
3. checks that the typed text arrived in the target window, byte for byte;
4. tests the CLI flags of a second instance (--hide / --toggle / --show / --settings);
5. writes <out>/summary.json and screenshots; exit code 1 on any failure.

Nothing is skipped silently: every check of report.json is listed with its status.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import desk  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TSX = os.path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs")
TARGET_TITLE = "OpenDive E2E target"
# Clipboard text that tells the app this script has finished with the settings pane (same string
# in apps/desktop/src/platform/tauri/selftest.ts).
SETTINGS_DONE = "opendive-selftest-settings-done"


def set_clipboard(text: str) -> None:
    try:
        if desk.IS_WIN:
            subprocess.run(["clip"], input=text, text=True, capture_output=True, timeout=20)
        elif desk.IS_MAC:
            subprocess.run(["pbcopy"], input=text, text=True, capture_output=True, timeout=20)
    except Exception as e:  # pragma: no cover - evidence only
        print(f"clipboard write failed: {e}")


def main() -> int:
    bin_path, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    os.makedirs(out, exist_ok=True)
    # A macOS `.app` path: start it through Launch Services (`open`), as a user would.
    launch_services = desk.IS_MAC and bin_path.endswith(".app")
    summary: dict = {"platform": sys.platform, "bin": bin_path, "launchServices": launch_services, "steps": {}}
    procs: list[subprocess.Popen] = []

    def step(name: str, ok: bool | None, detail: object = None) -> None:
        summary["steps"][name] = {"status": "pass" if ok else ("not-run" if ok is None else "fail"), "detail": detail}
        print(f"{'PASS' if ok else ('NOT RUN' if ok is None else 'FAIL'):7} {name}  {json.dumps(detail, ensure_ascii=False)[:300] if detail is not None else ''}", flush=True)

    def shot(name: str) -> None:
        p = os.path.join(out, f"{name}.png")
        if desk.screenshot(p):
            summary.setdefault("screenshots", {})[name] = desk.image_stats(p)

    try:
        sw, sh = desk.screen_size()
        summary["screen"] = f"{sw}x{sh}"
        shot("00-desktop")

        # mock LLM (slow chunks so streaming is observable)
        script = os.path.join(out, "mock-script.json")
        with open(script, "w", encoding="utf-8") as f:
            json.dump({"default": {"text": "one two three four five six seven eight nine ten eleven twelve", "chunkDelayMs": 80}}, f)
        mock_log = open(os.path.join(out, "mock.log"), "w", encoding="utf-8")
        procs.append(subprocess.Popen(["node", TSX, "packages/core/test/support/mock-llm-cli.ts", "--port", "0", "--script", script, "--quiet"],
                                      cwd=ROOT, stdout=mock_log, stderr=subprocess.STDOUT))
        base = ""
        for _ in range(200):
            m = re.search(r"listening on (http\S+)", open(mock_log.name, encoding="utf-8").read())
            if m:
                base = m.group(1)
                break
            time.sleep(0.1)
        step("harness.mock-llm", bool(base), base)

        # target window (text area; mirrored to typed.txt)
        typed = os.path.join(out, "typed.txt")
        tw, th = int(sw * 0.45), int(sh * 0.5)
        procs.append(subprocess.Popen([sys.executable, os.path.join(os.path.dirname(__file__), "target_window.py"),
                                       "--title", TARGET_TITLE, "--out", typed, "--geometry", f"{tw}x{th}+{int(sw * 0.05)}+{int(sh * 0.3)}"]))
        tgt = desk.wait_window(TARGET_TITLE, 30)
        step("harness.target-window", tgt is not None, repr(tgt))
        if tgt:
            desk.click(tgt.x + tgt.w // 2, tgt.y + tgt.h // 2)
            time.sleep(0.5)
        summary["foregroundBeforeApp"] = desk.foreground_title()

        # self-test run
        env = dict(os.environ)
        env.update({
            "OPENDIVE_SELFTEST": os.path.join(out, "report.json"),
            "OPENDIVE_SELFTEST_SSE_URL": f"{base}/chat/completions" if base else "",
            "OPENDIVE_SELFTEST_INPUT": "1",
            "OPENDIVE_SELFTEST_XTERM": TARGET_TITLE,
            "OPENDIVE_LOG": "info",
            "RUST_BACKTRACE": "1",
        })
        app_log_path = os.path.join(out, "app.log")
        app_log = open(app_log_path, "w", encoding="utf-8")
        t0 = time.time()
        if launch_services:
            # `open` asks Launch Services to start the bundle, like a double-click in the Finder: the app
            # is then its own "responsible process" for TCC (no permission inherited from this shell).
            cmd = ["open", "-n", "-W", "--stdout", app_log_path, "--stderr", app_log_path]
            for k, v in env.items():
                if k.startswith("OPENDIVE_") or k == "RUST_BACKTRACE":
                    cmd += ["--env", f"{k}={v}"]
            app_log.close()
            app = subprocess.Popen([*cmd, bin_path])
        else:
            app = subprocess.Popen([bin_path], env=env, stdout=app_log, stderr=subprocess.STDOUT)
        handled = 0
        shots_taken = False
        while app.poll() is None and time.time() - t0 < 300:
            try:
                reqs = re.findall(r"\[selftest\] REQUEST (.*)", open(app_log_path, encoding="utf-8", errors="replace").read())
            except OSError:
                reqs = []
            while handled < len(reqs):
                req = reqs[handled].strip()
                handled += 1
                print(f"  request: {req}", flush=True)
                if req.startswith("shortcut "):
                    time.sleep(0.2)
                    # Two presses, two injection paths (System Events, then our own CGEvents on
                    # macOS): the events list in the report shows which one(s) the app received.
                    desk.hotkey(req[len("shortcut "):])
                    if desk.IS_MAC:
                        time.sleep(1.5)
                        desk.combo(req[len("shortcut "):])
                elif req == "click-panel":
                    panel = desk.wait_window("OpenDive", 10, exact=True)
                    summary["panelWindow"] = repr(panel)
                    if panel:
                        desk.click(panel.x + panel.w // 2, panel.y + 20)
                    shot("10-panel-clicked")
                elif req == "settings-pane-opened":
                    pane, names = [], []
                    # System Settings can take seconds to appear (over 5 s on the Intel macOS runner).
                    # The app waits until this script puts SETTINGS_DONE in the clipboard (30 s at
                    # most): a fixed wait let the click on the target below land in the middle of
                    # the app's next checks (input.cursor-move failed with the cursor at that click).
                    for _ in range(30):
                        time.sleep(0.5)
                        names = sorted({f"{w.owner}:{w.title}" if w.owner else w.title for w in desk.windows()})
                        pane = [n for n in names if "Settings" in n or "Privacy" in n]
                        if pane:
                            break
                    time.sleep(0.5)
                    shot("04-permission-settings-pane")
                    summary["windowsAfterOpenSettings"] = names
                    step("permission-settings-pane.window", bool(pane), pane or names[:30])
                    # close it again so it does not cover the target window
                    if desk.IS_WIN:
                        subprocess.run(["taskkill", "/f", "/im", "SystemSettings.exe"], capture_output=True)
                    else:
                        subprocess.run(["pkill", "-x", "System Settings"], capture_output=True)
                    time.sleep(0.5)
                    if tgt:
                        desk.click(tgt.x + tgt.w // 2, tgt.y + tgt.h // 2)
                        time.sleep(0.3)
                    set_clipboard(SETTINGS_DONE)
            if not shots_taken and time.time() - t0 > 12:
                shot("05-app-running")
                shots_taken = True
            time.sleep(0.2)
        if app.poll() is None:
            app.kill()
            step("app.exit", False, "app still running after 300 s, killed")
        else:
            step("app.exit", app.returncode in (0, 1), {"code": app.returncode, "seconds": round(time.time() - t0, 1)})
        time.sleep(1.0)
        shot("20-after-selftest")

        # report
        report = None
        try:
            with open(os.path.join(out, "report.json"), encoding="utf-8") as f:
                report = json.load(f)
        except Exception as e:
            step("selftest.report", False, f"no report: {e}")
        if report is not None:
            summary["selftest"] = {"ok": report.get("ok"), "summary": report.get("summary"), "error": report.get("error")}
            step("selftest.report", report.get("error") is None, report.get("summary"))
            for c in report.get("checks", []):
                st = c["status"]
                ok = True if st == "pass" else (None if st == "skip" else False)
                step(f"selftest.{c['name']}", ok, c.get("detail") if st == "pass" else c.get("error"))

        # what the app typed into the target window
        want = 'echo opendive-typed > "$od_typed"'
        got = open(typed, encoding="utf-8").read() if os.path.exists(typed) else None
        step("input.typed-text-arrived", got is not None and want in got, {"want": want, "got": got})

        # CLI flags of a second instance (single-instance forwarding)
        if launch_services:
            step("cli.flags", None, "not run in the Launch Services mode (covered by the direct run)")
        else:
            run_cli_checks(bin_path, out, procs, step, shot)
    finally:
        for p in procs:
            try:
                p.kill()
            except Exception:
                pass
        if desk.IS_MAC:
            subprocess.run(["pkill", "-x", "opendive"], capture_output=True)
        with open(os.path.join(out, "summary.json"), "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2, ensure_ascii=False)

    failed = [k for k, v in summary["steps"].items() if v["status"] == "fail"]
    not_run = [k for k, v in summary["steps"].items() if v["status"] == "not-run"]
    print(f"\n{len(summary['steps'])} steps, {len(failed)} failed, {len(not_run)} not run")
    for k in failed:
        print(f"  failed: {k}")
    for k in not_run:
        print(f"  not run: {k}")
    return 1 if failed else 0


def run_cli_checks(bin_path, out, procs, step, shot) -> None:
    if True:
        cli_log = open(os.path.join(out, "app-cli.log"), "w", encoding="utf-8")
        env2 = {k: v for k, v in os.environ.items() if not k.startswith("OPENDIVE_SELFTEST")}
        first = subprocess.Popen([bin_path, "--hide"], env=env2, stdout=cli_log, stderr=subprocess.STDOUT)
        procs.append(first)
        time.sleep(8)

        def panel_shown() -> bool:
            return any(w.title == "OpenDive" and w.w > 0 for w in desk.windows("OpenDive"))

        def cli(name: str, args: list[str], want_shown: bool, title: str = "OpenDive") -> None:
            subprocess.run([bin_path, *args], env=env2, timeout=30, capture_output=True)
            time.sleep(1.5)
            shown = any(w.title == title and w.w > 0 for w in desk.windows(title))
            step(f"cli.{name}", shown == want_shown, {"want": "shown" if want_shown else "hidden", "got": "shown" if shown else "hidden"})

        step("cli.first-launch-hide", not panel_shown() and first.poll() is None, {"alive": first.poll() is None})
        cli("second-instance-toggle-show", ["--toggle"], True)
        cli("second-instance-toggle-hide", ["--toggle"], False)
        cli("show", ["--show"], True)
        shot("30-cli-show")
        cli("hide", ["--hide"], False)
        cli("settings", ["--settings", "shortcuts"], True, "OpenDive Settings")
        shot("31-cli-settings")
        step("cli.alive", first.poll() is None, None)


if __name__ == "__main__":
    sys.exit(main())
