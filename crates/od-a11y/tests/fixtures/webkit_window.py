#!/usr/bin/env python3
"""WebKitGTK (4.1, the engine Tauri uses on Linux) window loading page.html.
Prints READY when loaded and CLICK <n> whenever the page title becomes clicks:<n>."""
import os, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

page = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "page.html")
win = Gtk.Window(title="WebKit Fixture")
win.set_default_size(900, 700)
view = WebKit2.WebView()
win.add(view)

def on_load(v, ev):
    if ev == WebKit2.LoadEvent.FINISHED:
        GLib.timeout_add(500, lambda: (print("READY", flush=True), False)[1])

def on_title(v, _p):
    t = v.get_title() or ""
    if t.startswith("clicks:"):
        print("CLICK " + t.split(":", 1)[1], flush=True)

view.connect("load-changed", on_load)
view.connect("notify::title", on_title)
view.load_uri("file://" + os.path.abspath(page))
win.connect("destroy", Gtk.main_quit)
win.show_all()
Gtk.main()
