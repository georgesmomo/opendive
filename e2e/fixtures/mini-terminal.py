#!/usr/bin/env python3
"""A minimal terminal for the autonomy e2e (the X11 sandbox has no terminal emulator).

usage: mini-terminal.py <state.json> <home-dir>

GTK4 window titled "Terminal (e2e)", WM_CLASS "xterm" (OpenDive sees the app "xterm", a terminal).
A one-line prompt (Entry) has the keyboard focus; Enter runs the line with bash in <home-dir>, with
HOME=<home-dir> (so `ls ~` and `rm -rf ~/scratch` only ever touch that throw-away folder), and
appends the output below. A "Clear" button empties the output (a harmless target for clicks).
Writes {"ran": [commands], "ready": true} to <state.json> after every command.
"""
import json
import os
import subprocess
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk  # noqa: E402

OUT, HOME = sys.argv[1], os.path.abspath(sys.argv[2])
state = {"ran": [], "ready": False}
GLib.set_prgname("xterm")


def dump():
    with open(OUT + ".tmp", "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(OUT + ".tmp", OUT)


def on_activate(app):
    win = Gtk.ApplicationWindow(application=app, title="Terminal (e2e)")
    win.set_default_size(760, 420)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
    clear = Gtk.Button(label="Clear")
    # like a real terminal, clicking in it leaves the keyboard on the prompt
    clear.set_focus_on_click(False)
    box.append(clear)
    sw = Gtk.ScrolledWindow(vexpand=True)
    out = Gtk.TextView(editable=False, monospace=True)
    buf = out.get_buffer()
    sw.set_child(out)
    box.append(sw)
    entry = Gtk.Entry(placeholder_text="$ ")
    box.append(entry)
    win.set_child(box)

    def run(e):
        line = e.get_text()
        e.set_text("")
        state["ran"].append(line)
        env = dict(os.environ, HOME=HOME)
        try:
            p = subprocess.run(["bash", "-c", line], cwd=HOME, env=env, capture_output=True, text=True, timeout=20)
            text = p.stdout + p.stderr
        except Exception as ex:  # noqa: BLE001
            text = f"error: {ex}\n"
        buf.insert(buf.get_end_iter(), f"$ {line}\n{text}")
        dump()

    entry.connect("activate", run)
    def on_clear(*_):
        buf.set_text("")
        entry.grab_focus_without_selecting()

    clear.connect("clicked", on_clear)
    win.present()
    entry.grab_focus()
    state["ready"] = True
    dump()


app = Gtk.Application(application_id="dev.opendive.e2e.miniterm")
app.connect("activate", on_activate)
app.run([])
