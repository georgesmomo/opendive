#!/usr/bin/env python3
"""Native Wayland GTK4 target for the GNOME Wayland E2E (maximized, not fullscreen, so the
always-on-top OpenDive panel stays above it).
Layout (top → bottom): buttons "ALPHA" and "BETA" (each ~100 px high), a text field (TextView).
Writes its state as JSON to argv[1] on every change:
  {"clicks": {"ALPHA": n, "BETA": n}, "order": [...], "text": "...", "focused": bool, "ready": true}"""
import json
import os
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk  # noqa: E402

OUT = sys.argv[1]
state = {"clicks": {"ALPHA": 0, "BETA": 0}, "order": [], "text": "", "focused": False, "ready": False}


def dump(*_):
    with open(OUT + ".tmp", "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(OUT + ".tmp", OUT)


def on_activate(app):
    win = Gtk.ApplicationWindow(application=app, title="od-wl-target")
    css = Gtk.CssProvider()
    css.load_from_data(b"button { font-size: 28px; } textview { font-size: 20px; }")
    Gtk.StyleContext.add_provider_for_display(win.get_display(), css, 800)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
    row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8, homogeneous=True)
    for name in ("ALPHA", "BETA"):
        b = Gtk.Button(label=name)
        b.set_size_request(-1, 100)

        def clicked(btn, n=name):
            state["clicks"][n] += 1
            state["order"].append(n)
            btn.set_label(f"{n} ({state['clicks'][n]})")
            dump()

        b.connect("clicked", clicked)
        row.append(b)
    box.append(row)
    box.append(Gtk.Label(label="Text field:"))
    sw = Gtk.ScrolledWindow(vexpand=True)
    tv = Gtk.TextView()
    buf = tv.get_buffer()

    def changed(b):
        state["text"] = b.get_text(b.get_start_iter(), b.get_end_iter(), False)
        dump()

    buf.connect("changed", changed)
    sw.set_child(tv)
    box.append(sw)
    win.set_child(box)

    def active(w, _p):
        state["focused"] = w.is_active()
        dump()

    win.connect("notify::is-active", active)
    win.maximize()
    win.present()

    def ready():
        state["ready"] = True
        dump()
        return False

    GLib.timeout_add(800, ready)


app = Gtk.Application(application_id="org.opendive.WlE2ETarget")
app.connect("activate", on_activate)
app.run([])
