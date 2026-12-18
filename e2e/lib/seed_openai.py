"""Seed an isolated OpenDive profile for a real-OpenAI run through the local key proxy.

usage: python3 -I seed_openai.py <XDG_DATA_HOME> <XDG_CONFIG_HOME> <model> [lang] [max-steps]

The app only gets a placeholder key: e2e/real-model/openai-proxy.mjs adds the real one
(OPENDIVE_TEST_URL_REWRITE points api.openai.com at the proxy).
"""
import json
import os
import sys

data, config, model = sys.argv[1], sys.argv[2], sys.argv[3]
lang = sys.argv[4] if len(sys.argv) > 4 else "fr"
max_steps = int(sys.argv[5]) if len(sys.argv) > 5 else 50
settings = {
    "settings": {
        "general": {"language": lang},
        "onboardingDone": True,
        # this profile has already seen the running version: no "OpenDive was updated" strip
        "lastSeenVersion": open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "VERSION"), encoding="utf-8").read().strip(),
        "providers": [{"id": "openai", "kind": "openai", "label": "OpenAI", "enabled": True, "apiKeyRef": "openai-test"}],
        "roles": {"orchestrator": {"providerId": "openai", "model": model}},
        "voice": {"enabled": False},
        "speed": {"model": "default", "cursor": "fast"},
        "safety": {"maxStepsPerTask": max_steps, "confirm": "sensitive"},
    }
}
os.makedirs(os.path.join(data, "dev.opendive.app"), exist_ok=True)
with open(os.path.join(data, "dev.opendive.app", "settings.json"), "w", encoding="utf-8") as f:
    json.dump(settings, f)
os.makedirs(os.path.join(config, "dev.opendive.app"), exist_ok=True)
p = os.path.join(config, "dev.opendive.app", "secrets.json")
with open(p, "w", encoding="utf-8") as f:
    json.dump({"secrets": {"openai-test": "sk-proxy-placeholder"}}, f)
os.chmod(p, 0o600)
