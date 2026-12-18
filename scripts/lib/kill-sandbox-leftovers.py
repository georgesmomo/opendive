"""Kill what a sandbox run left behind (called by scripts/x11-sandbox.sh and wayland-sandbox.sh on exit).

usage: python3 -I kill-sandbox-leftovers.py <sandbox-id> [path ...]

A process is a leftover when it belongs to this user, is not this script or one of its ancestors,
and either carries OPENDIVE_SANDBOX_ID=<sandbox-id> in its environment (everything started inside
the sandbox, including D-Bus-activated services such as gvfsd and the `wsdd` it spawns when a GTK
file dialog opens) or has one of the given paths in its command line. Such a process can outlive
the sandbox, keep the output pipe of a test runner open and with it the shared sandbox lock.
SIGTERM first, SIGKILL 1 s later for the survivors. Prints what it killed.
"""
import os
import signal
import sys
import time


def ancestors():
    out = set()
    pid = os.getpid()
    while pid > 1:
        out.add(pid)
        try:
            with open(f"/proc/{pid}/stat", "rb") as f:
                pid = int(f.read().rsplit(b")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            break
    return out


def leftovers(marker, paths):
    uid = os.getuid()
    skip = ancestors()
    found = []
    for d in os.listdir("/proc"):
        if not d.isdigit() or int(d) in skip:
            continue
        pid = int(d)
        try:
            if os.stat(f"/proc/{pid}").st_uid != uid:
                continue
            with open(f"/proc/{pid}/environ", "rb") as f:
                env = f.read().split(b"\0")
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                cmd = f.read().replace(b"\0", b" ")
        except OSError:
            continue
        if marker in env or any(p in cmd for p in paths):
            found.append((pid, cmd.decode("utf-8", "replace")[:160]))
    return found


def main(argv):
    if not argv or not argv[0]:
        print(__doc__, file=sys.stderr)
        return 2
    marker = f"OPENDIVE_SANDBOX_ID={argv[0]}".encode()
    paths = [p.encode() for p in argv[1:] if len(p) > 8]
    found = leftovers(marker, paths)
    for pid, cmd in found:
        try:
            os.kill(pid, signal.SIGTERM)
            print(f"sandbox leftover killed: {pid} {cmd}", file=sys.stderr)
        except OSError:
            pass
    if found:
        time.sleep(1)
        for pid, _ in leftovers(marker, paths):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
    return 0


sys.exit(main(sys.argv[1:]))
