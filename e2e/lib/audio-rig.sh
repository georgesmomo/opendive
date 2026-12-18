#!/usr/bin/env bash
# Real-audio test rig: a virtual microphone and a virtual speaker in the user's PipeWire daemon,
# so a test drives the app's REAL capture path (cpal → ALSA "default" → PipeWire ALSA plugin) and
# REAL playback path, without touching the system defaults, volumes or the real devices.
#
#   source e2e/lib/audio-rig.sh
#   rig_up "$XDG_CONFIG_HOME"   # nodes + an ALSA config for THIS profile only (see below)
#   rig_record_start out.wav    # records what the app plays (virtual speaker)
#   rig_say request.wav         # "speaks" into the virtual microphone (blocks until played)
#   rig_record_stop
#   rig_down                    # removes every node; fails loudly if one is left
#
# How the app is pointed at the virtual nodes: ALSA loads `$XDG_CONFIG_HOME/alsa/asoundrc` (see
# /usr/share/alsa/alsa.conf). The scenario's isolated XDG_CONFIG_HOME gets one that redefines
# `pcm.!default` as the PipeWire ALSA plugin with `capture_node`/`playback_node` = the rig nodes,
# i.e. exactly the plugin the real desktop uses (`99-pipewire-default.conf`, nodes "-1" = default)
# with a different target. Only processes started with that XDG_CONFIG_HOME see it. (The plugin's
# PIPEWIRE_NODE environment variable would target the same node for capture AND playback, hence
# the ALSA config.) The PipeWire socket is reached through PIPEWIRE_RUNTIME_DIR because the X11
# sandbox gives its processes a private XDG_RUNTIME_DIR.
#
# Nodes (all owned by pw-loopback processes: killing them removes the nodes, even on a crash):
#   <id>_mouth (Audio/Sink)   → loopback →  <id>_mic (Audio/Source, 48 kHz FL/FR = the "laptop mic")
#   <id>_speaker (Audio/Sink) → loopback →  <id>_speaker_out (Audio/Source, recorded by pw-record)
# priority.session/driver = 1 so WirePlumber never prefers them as defaults (and the configured
# defaults stay set anyway: nothing here writes the default-node metadata).
RIG_PW_RUNTIME="${RIG_PW_RUNTIME:-/run/user/$(id -u)}"
RIG_ID="${RIG_ID:-od_rig_$$}"
RIG_PIDS=()
RIG_REC_PID=""

rig_log() { echo "[rig] $*"; }

_rig_has_node() { PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-cli ls Node 2>/dev/null | grep -q "node.name = \"$1\""; }

# rig_up <xdg-config-home-of-the-app>
rig_up() {
  local cfg=${1:?rig_up needs the app XDG_CONFIG_HOME}
  [[ -S "$RIG_PW_RUNTIME/pipewire-0" ]] || { rig_log "no PipeWire socket in $RIG_PW_RUNTIME"; return 1; }
  local common="audio.rate=48000 audio.channels=2 audio.position=[FL,FR] priority.session=1 priority.driver=1 node.virtual=true"
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-loopback -n "${RIG_ID}_micloop" -c 2 \
    --capture-props="media.class=Audio/Sink node.name=${RIG_ID}_mouth node.description=OpenDive-rig-mouth $common" \
    --playback-props="media.class=Audio/Source node.name=${RIG_ID}_mic node.description=OpenDive-rig-microphone $common" \
    >/dev/null 2>&1 &
  RIG_PIDS+=("$!")
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-loopback -n "${RIG_ID}_spkloop" -c 2 \
    --capture-props="media.class=Audio/Sink node.name=${RIG_ID}_speaker node.description=OpenDive-rig-speaker $common" \
    --playback-props="media.class=Audio/Source node.name=${RIG_ID}_speaker_out node.description=OpenDive-rig-speaker-monitor $common" \
    >/dev/null 2>&1 &
  RIG_PIDS+=("$!")
  local n
  for n in mouth mic speaker speaker_out; do
    local ok=0 i
    for i in $(seq 50); do _rig_has_node "${RIG_ID}_$n" && { ok=1; break; }; sleep 0.1; done
    (( ok )) || { rig_log "node ${RIG_ID}_$n did not appear"; rig_down; return 1; }
  done
  mkdir -p "$cfg/alsa"
  printf '%s\n' \
    "# Written by e2e/lib/audio-rig.sh for an isolated test profile only." \
    "pcm.!default {" \
    "  type pipewire" \
    "  playback_node \"${RIG_ID}_speaker\"" \
    "  capture_node \"${RIG_ID}_mic\"" \
    "  hint { show on description \"OpenDive test rig\" }" \
    "}" \
    "ctl.!default { type pipewire }" >"$cfg/alsa/asoundrc"
  export PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME"
  # A stream whose target vanished must not fall back to the real devices.
  export PIPEWIRE_PROPS="{ node.dont-fallback = true }"
  rig_log "up: ${RIG_ID}_mic / ${RIG_ID}_speaker (ALSA config $cfg/alsa/asoundrc)"
}

# rig_say <file.wav> — plays the file into the virtual microphone; blocks until the end.
rig_say() {
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-play --target "${RIG_ID}_mouth" "$1"
}

# rig_say_bg <file.wav> — same, in the background (pid in RIG_SAY_PID).
rig_say_bg() {
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-play --target "${RIG_ID}_mouth" "$1" &
  RIG_SAY_PID=$!
}

# rig_echo_on [volume] — laptop speakers without a headset: what the app plays on the virtual
# speaker comes back into the virtual microphone (third loopback, speaker_out → mouth), attenuated
# by `volume` (linear, default 0.5 ≈ -6 dB: the answer reaches the mic about as loud as the user's
# voice), 30 ms late. Its nodes are rig nodes (removed by rig_down).
rig_echo_on() {
  local vol=${1:-0.5}
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-loopback -n "${RIG_ID}_echoloop" -c 2 -d 0.03 \
    -C "${RIG_ID}_speaker_out" -P "${RIG_ID}_mouth" \
    --capture-props="node.name=${RIG_ID}_echo_in node.description=OpenDive-rig-echo-in node.dont-fallback=true" \
    --playback-props="node.name=${RIG_ID}_echo_out node.description=OpenDive-rig-echo-out node.dont-fallback=true" \
    >/dev/null 2>&1 &
  RIG_PIDS+=("$!")
  RIG_ECHO_PID=$!
  local i id=""
  for i in $(seq 50); do
    id="$(PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-cli ls Node 2>/dev/null | grep -B30 "node.name = \"${RIG_ID}_echo_out\"" | grep -o '^[[:space:]]*id [0-9]*' | grep -o '[0-9]*' | tail -1)"
    [[ -n "$id" ]] && break
    sleep 0.1
  done
  [[ -n "$id" ]] || { rig_log "echo loop did not appear"; return 1; }
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" wpctl set-volume "$id" "$vol" >/dev/null 2>&1
  rig_log "echo on: speaker → microphone at volume $vol (node $id)"
}

# rig_record_start <out.wav> [rate] [channels] — records the virtual speaker (default 24 kHz mono
# s16: small enough for the 25 MB STT upload limit over a long hands-free run).
rig_record_start() {
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-record --target "${RIG_ID}_speaker_out" --rate "${2:-24000}" --channels "${3:-1}" --format s16 "$1" >/dev/null 2>&1 &
  RIG_REC_PID=$!
  sleep 0.3
}

rig_record_stop() {
  [[ -n "$RIG_REC_PID" ]] || return 0
  kill -INT "$RIG_REC_PID" 2>/dev/null
  wait "$RIG_REC_PID" 2>/dev/null
  RIG_REC_PID=""
}

# Lists the links of the app's ALSA streams ("PipeWire ALSA [opendive]") — used to prove the app
# is connected to the rig and to nothing else.
rig_app_links() {
  PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-link -l 2>/dev/null
}

# rig_down — kills the loopbacks / recorder and checks nothing of ours is left in PipeWire.
rig_down() {
  local p
  rig_record_stop
  [[ -n "${RIG_SAY_PID:-}" ]] && kill "$RIG_SAY_PID" 2>/dev/null
  for p in "${RIG_PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done
  for p in "${RIG_PIDS[@]:-}"; do [[ -n "$p" ]] && wait "$p" 2>/dev/null; done
  RIG_PIDS=()
  local i
  for i in $(seq 30); do
    PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" pw-cli ls Node 2>/dev/null | grep -q "$RIG_ID" || break
    sleep 0.1
  done
  if PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" wpctl status 2>/dev/null | grep -q "OpenDive-rig\|$RIG_ID"; then
    rig_log "LEFTOVER rig nodes in PipeWire:"
    PIPEWIRE_RUNTIME_DIR="$RIG_PW_RUNTIME" wpctl status | grep "OpenDive-rig\|$RIG_ID"
    return 1
  fi
  rig_log "down: no rig node left (wpctl status checked)"
  return 0
}
