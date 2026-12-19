#!/usr/bin/env python3
"""Tap-to-listening latency from the app's timestamped log (opendive.log).

    tap_latency.py <opendive.log> <since: epoch seconds ($EPOCHREALTIME) or YYYY-MM-DDTHH:MM:SS.mmmZ>

Prints one line of key=value pairs (milliseconds from <since>, the moment the scenario sent the
shortcut or clicked the mic button):
    shortcut=<ms the native side received `cli: Shortcut("voiceToggle"`>  (absent for a click)
    listening=<ms the panel reported `state listening`>
    capture=<ms the native capture opened: `od-audio: capturing from`>
    stopped=<length of that capture, from `capture stopped after N ms`>  (when it has stopped)
Exit 1 when no capture opened after <since>.
"""
import re
import sys
from datetime import datetime, timezone

TS = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})Z ")


def parse(ts: str) -> float:
    return datetime.strptime(ts.rstrip("Z"), "%Y-%m-%dT%H:%M:%S.%f").replace(tzinfo=timezone.utc).timestamp()


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    arg = sys.argv[2].replace(",", ".")  # bash's $EPOCHREALTIME follows LC_NUMERIC
    since = float(arg) if re.fullmatch(r"\d+(\.\d+)?", arg) else parse(arg)
    found: dict[str, int] = {}
    with open(sys.argv[1], encoding="utf-8", errors="replace") as f:
        for line in f:
            m = TS.match(line)
            if not m:
                continue
            t = parse(m.group(1))
            if t < since:
                continue
            ms = round((t - since) * 1000)
            if "capture" not in found:
                if "shortcut" not in found and 'cli: Shortcut("voiceToggle"' in line:
                    found["shortcut"] = ms
                elif "listening" not in found and "webview[panel/voice]: state listening" in line:
                    found["listening"] = ms
                elif "od-audio: capturing from" in line:
                    found["capture"] = ms
            elif "od-audio: capture stopped after" in line:
                s = re.search(r"capture stopped after (\d+) ms", line)
                if s:
                    found["stopped"] = int(s.group(1))
                break
    print(" ".join(f"{k}={v}" for k, v in found.items()))
    return 0 if "capture" in found else 1


if __name__ == "__main__":
    sys.exit(main())
