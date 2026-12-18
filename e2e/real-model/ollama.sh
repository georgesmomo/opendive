#!/usr/bin/env bash
# Run the private ollama CLI:  e2e/real-model/ollama.sh create qwen3-4t -f e2e/real-model/Modelfile.qwen3-4t
export OLLAMA_HOST=127.0.0.1:11435
export OLLAMA_MODELS="$HOME/.cache/opendive/ollama/models"
export LD_LIBRARY_PATH="$HOME/.cache/opendive/ollama/lib/ollama"
exec "$HOME/.cache/opendive/ollama/bin/ollama" "$@"
