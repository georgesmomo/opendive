#!/usr/bin/env python3
"""Tiny purpose-built GTK window for od-a11y sandbox tests.

usage: test_window.py [--gtk 3|4] [--title TITLE] [--x X --y Y]

Widgets (accessible names in quotes):
  entry "Your name"  (labelled by a label "Your name")
  button "Increment"  -> label "Count: N"
  button "Reset"      -> label "Count: 0"
  check button "Enable feature"
  scale (0..100, value 25)
  icon-only button (no label, tooltip "Settings")
Prints "READY" on stdout once mapped and "CLICK <n>" on every increment.
"""
import argparse
import sys

ap = argparse.ArgumentParser()
ap.add_argument("--gtk", default="3")
ap.add_argument("--title", default="OD A11y Test")
ap.add_argument("--x", type=int, default=None)
ap.add_argument("--y", type=int, default=None)
args = ap.parse_args()

import gi  # noqa: E402

gi.require_version("Gtk", "3.0" if args.gtk == "3" else "4.0")
from gi.repository import GLib, Gtk  # noqa: E402

count = 0


def build(box_append):
    global count
    lab = Gtk.Label(label="Your name")
    entry = Gtk.Entry()
    entry.set_text("Ada")
    # Label relation -> accessible name of the entry.
    if args.gtk == "3":
        lab.set_mnemonic_widget(entry)
    else:
        entry.update_relation([Gtk.AccessibleRelation.LABELLED_BY], [[lab]]) if hasattr(entry, "update_relation") else None
        lab.set_mnemonic_widget(entry)
    counter = Gtk.Label(label="Count: 0")
    inc = Gtk.Button(label="Increment")
    reset = Gtk.Button(label="Reset")
    check = Gtk.CheckButton(label="Enable feature")
    scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 100, 1)
    scale.set_value(25)
    scale.set_size_request(200, -1)
    icon = Gtk.Button()
    if args.gtk == "3":
        icon.set_image(Gtk.Image.new_from_icon_name("emblem-system", Gtk.IconSize.BUTTON))
    else:
        icon.set_icon_name("emblem-system")
    icon.set_tooltip_text("Settings")

    def on_inc(_b):
        global count
        count += 1
        counter.set_text(f"Count: {count}")
        print(f"CLICK {count}", flush=True)

    def on_reset(_b):
        global count
        count = 0
        counter.set_text("Count: 0")

    inc.connect("clicked", on_inc)
    reset.connect("clicked", on_reset)
    for w in (lab, entry, inc, reset, counter, check, scale, icon):
        box_append(w)


def on_ready(*_a):
    print("READY", flush=True)
    return False


if args.gtk == "3":
    win = Gtk.Window(title=args.title)
    win.set_default_size(420, 360)
    if args.x is not None:
        win.move(args.x, args.y)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
    box.set_border_width(12)
    win.add(box)
    build(lambda w: box.pack_start(w, False, False, 0))
    win.connect("destroy", Gtk.main_quit)
    win.connect("map-event", lambda *a: GLib.timeout_add(300, on_ready))
    win.show_all()
    Gtk.main()
else:
    app = Gtk.Application(application_id=None)

    def activate(app):
        win = Gtk.ApplicationWindow(application=app, title=args.title)
        win.set_default_size(420, 360)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        for m in ("set_margin_top", "set_margin_bottom", "set_margin_start", "set_margin_end"):
            getattr(box, m)(12)
        win.set_child(box)
        build(box.append)
        win.present()
        GLib.timeout_add(800, on_ready)

    app.connect("activate", activate)
    app.run([sys.argv[0]])
