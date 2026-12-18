#!/usr/bin/env python3
"""Fullscreen GTK4 test target for the GNOME Wayland sandbox.
Top 120 px: a button (click -> "clicked N"); below: a scrolled TextView.
Writes its state as JSON to argv[1] on every change: {"clicks", "text", "scroll"}."""
import json
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib  # noqa: E402

OUT = sys.argv[1]
state = {"clicks": 0, "text": "", "scroll": 0.0}


def dump(*_):
    with open(OUT + ".tmp", "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    import os
    os.replace(OUT + ".tmp", OUT)


def on_activate(app):
    win = Gtk.ApplicationWindow(application=app, title="od-wl-target")
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    btn = Gtk.Button(label="CLICK ME")
    btn.set_size_request(-1, 120)

    def clicked(_b):
        state["clicks"] += 1
        btn.set_label(f"clicked {state['clicks']}")
        dump()

    btn.connect("clicked", clicked)
    box.append(btn)
    sw = Gtk.ScrolledWindow(vexpand=True)
    tv = Gtk.TextView(monospace=True)
    buf = tv.get_buffer()
    buf.set_text("\n".join(f"line {i}" for i in range(300)) + "\n")
    buf.place_cursor(buf.get_end_iter())
    base = buf.get_text(buf.get_start_iter(), buf.get_end_iter(), False)

    def changed(b):
        t = b.get_text(b.get_start_iter(), b.get_end_iter(), False)
        state["text"] = t[len(base):] if t.startswith(base) else t
        dump()

    buf.connect("changed", changed)
    sw.set_child(tv)
    adj = sw.get_vadjustment()

    def scrolled(a):
        state["scroll"] = a.get_value()
        dump()

    adj.connect("value-changed", scrolled)
    box.append(sw)
    win.set_child(box)
    win.fullscreen()
    win.present()
    GLib.timeout_add(500, lambda: (dump(), False)[1])


app = Gtk.Application(application_id="org.opendive.WlTarget")
app.connect("activate", on_activate)
app.run([])
