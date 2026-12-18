#!/usr/bin/env bash
# Start the private Ollama server (port 11435), short keep-alive, one model at a time.
O="$HOME/.cache/opendive/ollama"
export OLLAMA_HOST=127.0.0.1:11435
export OLLAMA_MODELS="$O/models"
export LD_LIBRARY_PATH="$O/lib/ollama"
export OLLAMA_KEEP_ALIVE=3m
export OLLAMA_MAX_LOADED_MODELS=1
export OLLAMA_NUM_PARALLEL=1
if ! curl -sf "http://$OLLAMA_HOST/api/version" >/dev/null; then
  nohup "$O/bin/ollama" serve > "$O/serve.log" 2>&1 &
  echo $! > "$O/serve.pid"
  for i in $(seq 1 30); do curl -sf "http://$OLLAMA_HOST/api/version" >/dev/null && break; sleep 1; done
fi
curl -s "http://$OLLAMA_HOST/api/version"; echo
