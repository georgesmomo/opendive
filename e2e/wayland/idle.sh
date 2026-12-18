#!/usr/bin/env bash
# Wayland: the GNOME screen-sharing session (orange indicator) is closed after the idle delay
# (OPENDIVE_IDLE_CLOSE_SECS, 60 s by default) and silently re-created by the next task
# (INSIDE the sandbox; scripts/wayland-e2e.sh idle).
source "$E2E_ROOT/e2e/wayland/lib.sh"
export OPENDIVE_IDLE_CLOSE_SECS=8
target_start || { fail "target window never became ready"; finish; }
mock_start e2e/wayland/handler.ts || { fail "mock LLM did not start"; finish; }
act '{"type":"click","at":{"x":300,"y":560}}'
sleep 0.5
app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
geom "$PANEL"
send_request() {
  act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 "{\"type\":\"type\",\"text\":\"$1\"}" sleep:200 '{"type":"key","combo":"Enter"}'
}
send_request "first request"
wait_audit done "" 120 && pass "first task finished" || fail "first task never finished"
created1=$(grep -c "od-screen gnome: .*session" "$OUT/app.log")
t0=$SECONDS
for _ in $(seq 60); do grep -q "idle for" "$OUT/app.log" && break; sleep 0.5; done
if grep -q "idle for" "$OUT/app.log"; then
  pass "idle close fired $((SECONDS - t0)) s after the task (delay 8 s)"
else
  fail "no idle close within 30 s"
fi
sleep 1
grep -q "Mutter session closed" "$OUT/app.log" && pass "Mutter session actually closed" || fail "session not closed (no 'Mutter session closed' log)"
# the next task re-creates the session on its first capture
n_before=$(wc -l <"$OUT/chat.jsonl")
geom "$PANEL"
send_request "second request"
for _ in $(seq 120); do (( $(wc -l <"$OUT/chat.jsonl") > n_before )) && break; sleep 0.25; done
(( $(wc -l <"$OUT/chat.jsonl") > n_before )) && pass "second task reached the model after the idle close" || fail "second task never reached the model"
imgs=$(python3 -c 'import json,sys; ls=[json.loads(l) for l in open(sys.argv[1])]; print(ls[-1]["images"])' "$OUT/chat.jsonl")
(( imgs > 0 )) && pass "second task captured the screen again (session re-created)" || fail "second task got no screenshot"
grep -E "idle|od-screen gnome" "$OUT/app.log" | tail -8
finish
