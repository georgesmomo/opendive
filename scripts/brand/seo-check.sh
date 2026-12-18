#!/usr/bin/env bash
# Re-run the measurements of docs/marketing/SEO-RESEARCH.md: search autocomplete for generic phrases and the number
# of public repositories per GitHub topic. Sends only the generic phrases and topic names below.
# Usage: scripts/brand/seo-check.sh [suggest|topics|all]   (default all; the topic part takes ~10 minutes because
# the unauthenticated search API allows 10 requests per minute)
set -u
what="${1:-all}"

SEEDS=(
  "chatgpt skydive" "skydive openai" "open source skydive" "computer use agent" "computer use open source"
  "ai that controls my computer" "claude computer use" "chatgpt agent alternative" "operator alternative open source"
  "ollama computer use" "local llm computer use" "gemini computer use" "voice control computer ai"
  "ai agent linux desktop" "wayland ai agent" "byok ai agent"
)
TOPICS=(
  computer-use computer-use-agent ai-agent desktop-agent desktop-automation voice-assistant llm llm-agent ollama
  local-llm openai claude gemini byok tauri rust linux wayland accessibility agent-skills
)

if [[ "$what" == suggest || "$what" == all ]]; then
  for q in "${SEEDS[@]}"; do
    echo "== $q"
    curl -s -G "https://suggestqueries.google.com/complete/search" --data-urlencode "client=firefox" \
      --data-urlencode "hl=en" --data-urlencode "q=$q"
    echo
    sleep 1
  done
fi

if [[ "$what" == topics || "$what" == all ]]; then
  for t in "${TOPICS[@]}"; do
    n=$(curl -s "https://api.github.com/search/repositories?q=topic:$t&per_page=1" | grep -m1 total_count | tr -dc 0-9)
    echo "topic $t repositories=${n:-rate-limited}"
    sleep 7
  done
fi
