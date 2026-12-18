#!/usr/bin/env bash
# GNOME Wayland E2E (runs INSIDE the sandbox, see scripts/wayland-e2e.sh): a real task through the
# real app. The user is in a native Wayland app (target.py, text field focused), types a request
# into the panel (XWayland) and presses Enter; the scripted model types text WITHOUT clicking first
# (focus hand-back), clicks ALPHA and BETA by image coordinates, clicks the field, types an accented
# sentence, `done`. Then the user sends a second request (composer still typable after the task).
source "$E2E_ROOT/e2e/wayland/lib.sh"
EXPECT_TEXT="Bonjour Café déjà vu à Noël, ça marche très bien: 5€ ñ ü ö!"
REQUEST="click the two buttons then write my sentence"

target_start || { fail "target window never became ready"; finish; }
mock_start e2e/wayland/handler.ts || { fail "mock LLM did not start"; finish; }
# the user was working in the target: its text field has the focus
act '{"type":"click","at":{"x":300,"y":560}}'
sleep 0.5
app_start || { tail -20 "$OUT/app.log"; fail "panel window never mapped"; finish; }
pass "panel mapped (XWayland window $PANEL)"
geom "$PANEL"; log "panel at $X,$Y ${WIDTH}x$HEIGHT"
shot 1-panel
# the user clicks the composer, types the request, Enter (the sandbox's own RemoteDesktop input)
REQ_JSON=$(python3 -c 'import json,sys; print(json.dumps({"type":"type","text":sys.argv[1]}))' "$REQUEST")
act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 "$REQ_JSON" sleep:200 '{"type":"key","combo":"Enter"}'

if wait_audit done "" 120; then pass "agent finished (done event)"; else fail "agent never finished"; fi
sleep 1.5
shot 2-after-task
xwininfo -id "$PANEL" | grep -E "Map State|Absolute|Width|Height" | tr -s ' ' | tr '\n' ' '; echo
xprop -id "$PANEL" _NET_WM_STATE WM_HINTS | tr '\n' ' '; echo
if [[ -n "$(mapped '^OpenDive$')" ]]; then pass "panel still mapped after the task"; else fail "panel not mapped after the task"; fi
log "target state: $(cat "$TSTATE")"
[[ "$(tstate 'clicks["ALPHA"]')" == 1 ]] && pass "ALPHA clicked once" || fail "ALPHA clicks = $(tstate 'clicks["ALPHA"]')"
[[ "$(tstate 'clicks["BETA"]')" == 1 ]] && pass "BETA clicked once" || fail "BETA clicks = $(tstate 'clicks["BETA"]')"
[[ "$(tstate '",".join(order)')" == "ALPHA,BETA" ]] && pass "click order ALPHA,BETA" || fail "click order: $(tstate 'order')"
got="$(tstate 'text')"
if [[ "$got" == "$EXPECT_TEXT" ]]; then
  pass "target received the exact text (first chunk typed without a click: focus was handed back)"
else
  fail "target text: $(printf '%q' "$got") expected $(printf '%q' "$EXPECT_TEXT")"
fi
user_text="$(head -1 "$OUT/requests.txt" | cut -f2-)"
log "request as received by the model: $user_text"
[[ "$user_text" == *"$REQUEST"* ]] && pass "request typed into the panel arrived intact" || fail "request arrived as: $user_text"
sys="$(python3 -c 'import json,sys; print(json.loads(open(sys.argv[1]).readline())["systemText"])' "$OUT/chat.jsonl")"
[[ "$sys" == *"ENVIRONMENT NOTES (GNOME Wayland"* ]] && pass "Wayland notes in the system prompt" || fail "no Wayland notes in the system prompt"
imgs="$(python3 -c 'import json,sys; print(sum(json.loads(l)["images"] for l in open(sys.argv[1])))' "$OUT/chat.jsonl")"
(( imgs > 0 )) && pass "model received $imgs screenshot(s) (saved as model-*.jpg)" || fail "model received no screenshot"

# the composer is still typable after the task: send a second request
n_before=$(wc -l <"$OUT/chat.jsonl")
geom "$PANEL"
act "{\"type\":\"click\",\"at\":{\"x\":$((X + WIDTH / 2)),\"y\":$((Y + HEIGHT - 62))}}" sleep:300 '{"type":"type","text":"second request"}' sleep:200 '{"type":"key","combo":"Enter"}'
for _ in $(seq 120); do (( $(wc -l <"$OUT/chat.jsonl") > n_before )) && break; sleep 0.25; done
last="$(tail -1 "$OUT/requests.txt" | cut -f2-)"
[[ "$last" == *"second request"* ]] && pass "composer typable after the task (second request sent)" || fail "second request not received (got: $last)"
sleep 2
shot 3-second
[[ "$(tstate 'text')" == "$EXPECT_TEXT" ]] && pass "second request did not leak into the target" || fail "target text changed: $(tstate 'text')"
grep -E "focus|yield|WARN|ERROR" "$OUT/app.log" | grep -v arboard | tail -15
finish
