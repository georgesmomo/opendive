#!/usr/bin/env bash
# Stop a running real-app sandbox run (the sandbox tears down Xvfb, the app and the target).
for p in $(ps -eo pid,args | awk '/[x]11-sandbox.sh/ {print $1}'); do kill "$p" 2>/dev/null; done
for p in $(ps -eo pid,args | awk '/[r]un-real.sh/ {print $1}'); do kill "$p" 2>/dev/null; done
sleep 3
ps -eo pid,args | grep -E "[X]vfb|[r]eal-run" || echo "clean"
