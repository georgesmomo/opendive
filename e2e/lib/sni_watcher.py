"""A minimal StatusNotifier host for the e2e sandbox, so the scenarios can open and click the TRAY MENU the
way GNOME's AppIndicator extension does (D-Bus: org.kde.StatusNotifierWatcher + com.canonical.dbusmenu).

  python3 -I sni_watcher.py serve STATE_FILE        own org.kde.StatusNotifierWatcher on the session bus and
                                                    write "bus_name object_path" of each registered item
  python3 -I sni_watcher.py menu STATE_FILE         print the menu: id<TAB>label<TAB>enabled<TAB>toggle-state
  python3 -I sni_watcher.py click STATE_FILE LABEL  send a "clicked" event to the item whose label is LABEL
Exit code 1 when no item is registered or the label is not in the menu.
"""
import sys

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

WATCHER_XML = """
<node>
  <interface name="org.kde.StatusNotifierWatcher">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
    <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
    <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
    <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
    <property name="ProtocolVersion" type="i" access="read"/>
    <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
    <signal name="StatusNotifierHostRegistered"/>
  </interface>
</node>
"""


def serve(state_file):
    items = []
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    node = Gio.DBusNodeInfo.new_for_xml(WATCHER_XML)

    def on_call(conn, sender, path, iface, method, params, invocation):
        if method == "RegisterStatusNotifierItem":
            arg = params.unpack()[0]
            name, obj = (sender, arg) if arg.startswith("/") else (arg, "/StatusNotifierItem")
            items.append("%s %s" % (name, obj))
            with open(state_file, "w") as f:
                f.write("\n".join(items) + "\n")
            conn.emit_signal(None, "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher", "StatusNotifierItemRegistered", GLib.Variant("(s)", (arg,)))
        invocation.return_value(None)

    def on_get(conn, sender, path, iface, prop):
        if prop == "RegisteredStatusNotifierItems":
            return GLib.Variant("as", items)
        if prop == "IsStatusNotifierHostRegistered":
            return GLib.Variant("b", True)
        return GLib.Variant("i", 0)

    bus.register_object("/StatusNotifierWatcher", node.interfaces[0], on_call, on_get, None)
    Gio.bus_own_name_on_connection(bus, "org.kde.StatusNotifierWatcher", Gio.BusNameOwnerFlags.NONE, None, None)
    print("sni watcher ready", flush=True)
    GLib.MainLoop().run()


def item(state_file):
    try:
        lines = [l.split() for l in open(state_file) if l.strip()]
    except FileNotFoundError:
        lines = []
    if not lines:
        print("no tray item registered", file=sys.stderr)
        sys.exit(1)
    return lines[-1]


def menu_proxy(state_file):
    name, obj = item(state_file)
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    props = bus.call_sync(name, obj, "org.freedesktop.DBus.Properties", "Get", GLib.Variant("(ss)", ("org.kde.StatusNotifierItem", "Menu")), GLib.VariantType("(v)"), Gio.DBusCallFlags.NONE, 3000, None)
    menu_path = props.unpack()[0]
    return bus, name, menu_path


def layout(state_file):
    bus, name, menu_path = menu_proxy(state_file)
    r = bus.call_sync(name, menu_path, "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, [])), None, Gio.DBusCallFlags.NONE, 3000, None)
    _rev, root = r.unpack()
    out = []

    def walk(node):
        nid, props, children = node
        if nid != 0:
            out.append((nid, props.get("label", ""), props.get("enabled", True), props.get("toggle-state", -1), props.get("visible", True)))
        for c in children:
            walk(c)

    walk(root)
    return bus, name, menu_path, out


def main(argv):
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    cmd, state = argv[0], argv[1]
    if cmd == "serve":
        serve(state)
        return 0
    bus, name, menu_path, entries = layout(state)
    if cmd == "menu":
        for nid, label, enabled, toggle, visible in entries:
            if visible:
                print("%d\t%s\t%s\t%s" % (nid, label.replace("_", ""), "enabled" if enabled else "disabled", toggle))
        return 0
    if cmd == "click":
        want = argv[2]
        for nid, label, enabled, _t, visible in entries:
            if label.replace("_", "") == want and visible:
                bus.call_sync(name, menu_path, "com.canonical.dbusmenu", "Event", GLib.Variant("(isvu)", (nid, "clicked", GLib.Variant("i", 0), 0)), None, Gio.DBusCallFlags.NONE, 3000, None)
                return 0
        print("no menu item %r" % want, file=sys.stderr)
        return 1
    return 2


sys.exit(main(sys.argv[1:]))
