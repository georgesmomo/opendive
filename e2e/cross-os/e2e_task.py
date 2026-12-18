"""End-to-end task on a Windows or macOS desktop (CI runner), the counterpart of the Linux scenario
02-typing: the real app, driven by the scripted mock model (e2e/handlers/cross-os-typing.ts), clicks
into a text window, types an ASCII line, presses Enter and types an accented line. The effect is
checked in the target window itself (its text is mirrored to a file), not in the app's own logs.

  python e2e/cross-os/e2e_task.py <opendive executable> <out dir>

The profile is seeded (provider = the mock server, onboarding done) in the app's real data
directory: run it on a throw-away machine only (CI runner).
"""
from __future__ import annotations

import glob
import json
import os
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import desk  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TSX = os.path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs")
TARGET_TITLE = "OpenDive E2E target"
ASCII = "Hello world 123"
ACCENTS = "Café déjà vu, ça marche: 5€ ñ ü ö"
TASK = "type my greeting into the text window"


def audit(data_root: str) -> list[tuple[str, str]]:
    dbs = glob.glob(os.path.join(data_root, "dev.opendive.app", "**", "history.sqlite3"), recursive=True)
    if not dbs:
        return []
    try:
        con = sqlite3.connect(f"file:{dbs[0]}?mode=ro", uri=True, timeout=2)
        rows = con.execute("SELECT kind, summary FROM audit ORDER BY id").fetchall()
        con.close()
        return [(k, str(s)) for k, s in rows]
    except sqlite3.Error:
        return []


def main() -> int:
    bin_path, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    os.makedirs(out, exist_ok=True)
    steps: dict = {}
    procs: list[subprocess.Popen] = []

    def step(name: str, ok: bool | None, detail: object = None) -> None:
        steps[name] = {"status": "pass" if ok else ("not-run" if ok is None else "fail"), "detail": detail}
        print(f"{'PASS' if ok else ('NOT RUN' if ok is None else 'FAIL'):7} {name}  {json.dumps(detail, ensure_ascii=False)[:300] if detail is not None else ''}", flush=True)

    def shot(name: str) -> None:
        p = os.path.join(out, f"{name}.png")
        if desk.screenshot(p):
            steps.setdefault("_screenshots", {})[name] = desk.image_stats(p)

    data_root, config_root = desk.app_dirs()
    try:
        sw, sh = desk.screen_size()
        # target window: left part of the screen; the scripted click lands at its centre
        tx, ty, tw, th = int(sw * 0.04), int(sh * 0.25), int(sw * 0.42), int(sh * 0.5)
        env = dict(os.environ)
        env["E2E_CLICK_FX"] = str((tx + tw / 2) / sw)
        env["E2E_CLICK_FY"] = str((ty + th / 2) / sh)

        mock_log = open(os.path.join(out, "mock.log"), "w", encoding="utf-8")
        procs.append(subprocess.Popen(["node", TSX, "e2e/lib/mock.ts", "e2e/handlers/cross-os-typing.ts", "--out", out,
                                       "--data", data_root, "--config", config_root], cwd=ROOT, env=env,
                                      stdout=mock_log, stderr=subprocess.STDOUT))
        base_file = os.path.join(out, "mock.base")
        for _ in range(300):
            if os.path.exists(base_file) and os.path.getsize(base_file) > 0:
                break
            time.sleep(0.1)
        step("harness.mock-llm", os.path.exists(base_file), open(base_file).read() if os.path.exists(base_file) else None)

        typed = os.path.join(out, "typed.txt")
        procs.append(subprocess.Popen([sys.executable, os.path.join(os.path.dirname(__file__), "target_window.py"),
                                       "--title", TARGET_TITLE, "--out", typed, "--geometry", f"{tw}x{th}+{tx}+{ty}"]))
        tgt = desk.wait_window(TARGET_TITLE, 30)
        step("harness.target-window", tgt is not None, repr(tgt))

        app_env = dict(os.environ)
        app_env.update({"OPENDIVE_SECRETS": "file", "OPENDIVE_LOG": "info", "RUST_BACKTRACE": "1"})
        app_log_path = os.path.join(out, "app.log")
        if desk.IS_MAC and bin_path.endswith(".app"):
            # Launch Services, like a double-click: no permission inherited from this shell, so this
            # shows what a user sees before granting Screen Recording / Accessibility.
            cmd = ["open", "-n", "-W", "--stdout", app_log_path, "--stderr", app_log_path]
            for k in ("OPENDIVE_SECRETS", "OPENDIVE_LOG", "RUST_BACKTRACE"):
                cmd += ["--env", f"{k}={app_env[k]}"]
            app = subprocess.Popen([*cmd, bin_path])
        else:
            app_log = open(app_log_path, "w", encoding="utf-8")
            app = subprocess.Popen([bin_path], env=app_env, stdout=app_log, stderr=subprocess.STDOUT)
        procs.append(app)
        panel = desk.wait_window("OpenDive", 90, exact=True)
        step("app.panel-shown", panel is not None, repr(panel))
        time.sleep(4)
        shot("01-panel-up")
        if not panel:
            return 1
        panel = desk.wait_window("OpenDive", 5, exact=True) or panel

        # The user works in the target window, then turns to the panel (as scenario 02 on Linux
        # activates its xterm): the app records it as the window to give the focus back to.
        if tgt:
            desk.click(tgt.x + tgt.w // 2, tgt.y + tgt.h // 2)
            time.sleep(1.0)
        # submit the task like a user: click the composer, type, Enter
        desk.click(panel.x + panel.w // 2, panel.y + panel.h - 62)
        time.sleep(0.6)
        desk.type_text(TASK, 0.03)
        time.sleep(0.4)
        shot("02-task-typed")
        desk.combo("enter")

        t0 = time.time()
        approved = 0
        done = False
        while time.time() - t0 < 150 and app.poll() is None:
            rows = audit(data_root)
            conf = sum(1 for k, s in rows if k == "confirmation" and "Confirmation requested" in s)
            if conf > approved:
                approved = conf
                time.sleep(1)
                desk.combo("y")
            if any(k == "done" for k, _ in rows):
                done = True
                break
            time.sleep(0.5)
        time.sleep(2)
        shot("03-after-task")
        rows = audit(data_root)
        with open(os.path.join(out, "audit.tsv"), "w", encoding="utf-8") as f:
            f.writelines(f"{k}\t{s}\n" for k, s in rows)
        step("agent.done", done, {"seconds": round(time.time() - t0, 1), "confirmationsApproved": approved,
                                  "audit": [f"{k}: {s}" for k, s in rows][-14:]})
        tool_calls = " | ".join(s for k, s in rows if k == "tool-call")
        step("agent.click-audited", "Click" in tool_calls, None)
        step("agent.type-audited", "Type" in tool_calls, None)

        got = open(typed, encoding="utf-8").read() if os.path.exists(typed) else None
        lines = (got or "").split("\n")
        step("effect.ascii-line", len(lines) >= 1 and lines[0] == ASCII, {"got": lines[0] if lines else None})
        step("effect.unicode-line", len(lines) >= 2 and lines[1] == ACCENTS, {"got": lines[1] if len(lines) > 1 else None})
        step("app.alive", app.poll() is None, None)
    finally:
        for p in procs:
            try:
                p.kill()
            except Exception:
                pass
        if desk.IS_MAC:
            subprocess.run(["pkill", "-x", "opendive"], capture_output=True)
        with open(os.path.join(out, "summary.json"), "w", encoding="utf-8") as f:
            json.dump({"platform": sys.platform, "steps": steps}, f, indent=2, ensure_ascii=False)
    failed = [k for k, v in steps.items() if not k.startswith("_") and v["status"] == "fail"]
    print(f"\n{len(steps)} steps, {len(failed)} failed: {failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
