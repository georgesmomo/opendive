#!/usr/bin/env bash
# Wayland: while the agent acts the panel is non-focusable; its Stop button must still work with a
# plain click (INSIDE the sandbox; scripts/wayland-e2e.sh stop).
source "$E2E_ROOT/e2e/wayland/lib.sh"
target_start || { fail "target"; finish; }
mock_start e2e/wayland/stop-handler.ts || { fail "mock"; finish; }
act '{"type":"click","at":{"x":300,"y":560}}'
app_start || { fail "panel never mapped"; finish; }
geom "$PANEL"
act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 '{"type":"type","text":"wait a bit"}' sleep:200 '{"type":"key","combo":"Enter"}'
wait_audit tool-call "Wait" 60 && pass "agent is waiting (task running)" || fail "agent never reached the wait"
sleep 1.5
shot stop-1-acting
geom "$PANEL"; log "panel while acting: $X,$Y ${WIDTH}x$HEIGHT"
# Stop button: right end of the status line under the header
act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH - 54)),\"y\":$((Y + 65))}}"
sleep 3
shot stop-2-after-click
audit >"$OUT/audit.txt"
if grep -q "^done" "$OUT/audit.txt"; then fail "task was not stopped (done reached)"; else pass "Stop click ended the task before the wait finished"; fi
sleep 10
grep -q "^done" <(audit) && fail "task continued after Stop" || pass "no done after Stop"
log "audit tail: $(audit | tail -3 | tr '\n' '|')"
finish
