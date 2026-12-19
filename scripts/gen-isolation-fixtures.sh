#!/usr/bin/env bash
# Generates (once) the speech fixtures of the voice-isolation bench and of scenario 13's noisy cases
# with OpenAI TTS. Needs OPENAI_API_KEY (run it through the key wrapper). Existing files are kept.
#   <with-openai-key.sh> scripts/gen-isolation-fixtures.sh
# Near voice ("the user") = onyx; far voices (TV, people in the room) = nova, shimmer, echo.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
FX="$ROOT/e2e/fixtures/isolation"
mkdir -p "$FX"
TSX="$ROOT/node_modules/.bin/tsx"
gen() { # gen <name> <voice> <text>
  [[ -s "$FX/$1.wav" ]] && { echo "keep $1"; return 0; }
  (cd "$ROOT" && "$TSX" e2e/lib/openai-audio.ts tts "$3" "$FX/$1.wav" tts-1-hd "$2")
}
gen u-meteo onyx "Ouvre le navigateur et cherche la météo de demain à Lyon."
gen u-calcul onyx "Combien font douze plus trente ?"
gen u-capitale onyx "Quelle est la capitale de l'Italie ?"
gen u-arrete onyx "Arrête !"
gen u-attends onyx "Attends."
gen u-reprends onyx "Reprends."
gen u-suite onyx "Et ensuite tu regardes aussi le site de la mairie."
gen tv-1 nova "Et maintenant la météo. Demain, des nuages sur le nord du pays avec des averses en fin de journée, et un grand soleil dans le sud, où il fera jusqu'à vingt-deux degrés."
gen tv-2 shimmer "Les marchés financiers ont terminé la séance en légère hausse, portés par le secteur de l'énergie, tandis que l'euro reculait face au dollar."
gen tv-3 echo "Bon, on se retrouve à midi devant la gare, et n'oublie pas d'apporter les billets pour le concert de ce soir."
gen tv-stop nova "Stop ! Arrête, arrête."
# Human-variation set (Lot V3): short replies and more requests by the same near voice; the
# loudness variation itself (−15…−32 dBFS, trailing off) is applied by e2e/lib/gate-bench.ts.
gen u-oui onyx "Oui."
gen u-non onyx "Non."
gen u-stop onyx "Stop."
gen u-vasy onyx "Vas-y."
gen u-paris onyx "Et la météo à Paris ?"
gen u-mail onyx "Ouvre ma messagerie et lis le dernier message."
gen u-plutot onyx "Non, cherche plutôt les horaires du musée."
gen u-coupe onyx "Coupe le micro."
ls -la "$FX"
