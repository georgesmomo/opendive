"""Find an element in an od-a11y snapshot summary (stdin, `snapshot --summary`) and print the centre of
its box as `x y`. Lets the e2e scenarios click what a user sees (role + accessible name) instead of
fixed pixel coordinates.

usage: snapshot --scope screen --summary | python3 -I a11y_find.py [--role button] [--nth N] [--exact] [--in "Window name"] [--max-y Y] <name>
  name: substring of the accessible name (case-insensitive), or the exact name with --exact.
  --in: only elements of the top-level window whose name contains this text.
  --max-y: only elements whose bottom edge is above Y (not clipped by the bottom of a window).
Exit code 1 when nothing matches. Disabled and offscreen elements are skipped unless --any-state.
"""
import re
import sys

# name / value are Rust {:?} strings: quotes inside are escaped (\"), so match escapes explicitly.
LINE = re.compile(r'^\s*(\d+)\s+<\s*(\d+|-)>\s+(\S+)\s+"((?:[^"\\]|\\.)*)"(?:\s+=\s+"((?:[^"\\]|\\.)*)")?\s+\[(-?\d+),(-?\d+) (\d+)x(\d+)\]\s*(.*)$')


def main(argv):
    role = None
    nth = 0
    exact = False
    any_state = False
    within = None
    max_y = None
    with_window = False
    name = None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--role":
            role = argv[i + 1]; i += 2; continue
        if a == "--nth":
            nth = int(argv[i + 1]); i += 2; continue
        if a == "--in":
            within = argv[i + 1].lower(); i += 2; continue
        if a == "--with-window":
            with_window = True; i += 1; continue
        if a == "--max-y":
            max_y = int(argv[i + 1]); i += 2; continue
        if a == "--exact":
            exact = True; i += 1; continue
        if a == "--any-state":
            any_state = True; i += 1; continue
        name = a
        i += 1
    if name is None:
        print(__doc__, file=sys.stderr)
        return 2
    name = name.replace(" ", " ").replace(" ", " ")
    nodes = {}
    tops = {}
    hits = []
    for raw in sys.stdin:
        m = LINE.match(raw.rstrip("\n"))
        if not m:
            continue
        idx, parent, r, n, _value, x, y, w, h, states = m.groups()
        # names are printed with Rust's {:?}: no-break spaces arrive as the escapes \u{a0} / \u{202f}
        n = n.replace("\\u{a0}", " ").replace("\\u{202f}", " ").replace(" ", " ").replace(" ", " ")
        # other escapes: combining marks Rust prints as \u{…} (the Devanagari virama of "हिन्दी")
        n = re.sub(r"\\u\{([0-9a-fA-F]+)\}", lambda e: chr(int(e.group(1), 16)), n)
        nodes[idx] = (parent, r, n)
        if parent == "-":
            tops[idx] = (int(x), int(y), int(w), int(h))
        if role and r != role:
            continue
        ok = (n == name) if exact else (name.lower() in n.lower())
        if not ok:
            continue
        if not any_state and ("disabled" in states or "offscreen" in states):
            continue
        if max_y is not None and int(y) + int(h) > max_y:
            continue
        if int(w) <= 0 or int(h) <= 0:
            continue
        hits.append((idx, int(x) + int(w) // 2, int(y) + int(h) // 2))
    if within:
        def top(idx):
            while True:
                p = nodes.get(idx)
                if not p or p[0] == "-":
                    return nodes.get(idx, ("", "", ""))[2].lower()
                idx = p[0]
        hits = [hh for hh in hits if within in top(hh[0])]
    if len(hits) <= nth:
        return 1
    if with_window:
        # window-relative trees (XWayland apps on a Wayland session): the caller adds the window origin
        idx = hits[nth][0]
        while nodes.get(idx) and nodes[idx][0] != "-":
            idx = nodes[idx][0]
        wx, wy, ww, wh = tops.get(idx, (0, 0, 0, 0))
        print("%d %d %d %d %d %d %s" % (hits[nth][1], hits[nth][2], wx, wy, ww, wh, nodes.get(idx, ("", "", ""))[2]))
        return 0
    print("%d %d" % (hits[nth][1], hits[nth][2]))
    return 0


sys.exit(main(sys.argv[1:]))
