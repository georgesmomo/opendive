<div align="center">

<img src="assets/brand/app-icon.png" alt="Logo d'OpenDive : un curseur dans un anneau vert et noir" width="96">

# OpenDive

**Un agent open source qui utilise votre ordinateur, avec le LLM de votre choix.**<br>
Dites ou tapez une demande : OpenDive regarde l'écran et s'en charge à la souris et au clavier,<br>
avec votre propre clé d'API (OpenAI, Claude, Gemini, OpenRouter…) ou un modèle local (Ollama, LM Studio).

[![Licence : MIT](https://img.shields.io/badge/licence-MIT-0A8F6E)](LICENSE)
[![État : préversion](https://img.shields.io/badge/%C3%A9tat-pr%C3%A9version-orange)](#état-actuel-préversion)
[![Plateforme : Linux](https://img.shields.io/badge/plateforme-Linux%20(X11%2C%20GNOME%20Wayland)-1A1F24)](#état-actuel-préversion)

Installer : [Linux](#linux) · [Windows](#windows) · [macOS](#macos)

[Démarrage rapide](#démarrage-rapide) · [Modèles](#votre-modèle-ou-un-modèle-local) · [Sécurité](#confidentialité-et-sécurité) · [Face à Skydive](#opendive-et-chatgpt-skydive) · [Questions](#questions-fréquentes) · [English](README.md)

</div>

<p align="center">
  <img src="docs/screenshots/readme-confirm-sensitive-action.png" width="760"
       alt="Le panneau d'OpenDive à côté d'une calculatrice. L'agent va cliquer sur la touche 7 et affiche une carte « Approve this action? » avec les boutons Approve et Deny, le compteur d'étapes et un bouton Stop rouge.">
</p>
<p align="center"><sub>La vraie application, session de test Linux sans écran, modèle de test scripté : le modèle a déclaré le clic sensible, d'où la carte de confirmation. Interface en anglais ici (la langue par défaut) ; elle existe aussi en français (Réglages → Général). Des vidéos de démonstration arrivent.</sub></p>

OpenDive est une alternative indépendante et open source à **ChatGPT Skydive** et aux autres agents d'utilisation
de l'ordinateur (*computer use*). Il n'est **ni affilié à OpenAI, Anthropic, Google ou Microsoft, ni approuvé par
eux** ([marques](#marques-et-affiliation)). Il fonctionne **aujourd'hui sous Linux** (X11, et GNOME sous Wayland) ;
les versions Windows et macOS passent leurs tests sur des machines virtuelles d'intégration continue, mais n'ont
encore été utilisées sur aucun vrai ordinateur.

## Sommaire

- [Ce qu'il sait faire](#ce-quil-sait-faire)
- [État actuel (préversion)](#état-actuel-préversion)
- [Démarrage rapide](#démarrage-rapide)
- [Votre modèle, ou un modèle local](#votre-modèle-ou-un-modèle-local)
- [Confidentialité et sécurité](#confidentialité-et-sécurité)
- [Voix](#voix)
- [Skills](#skills)
- [Comment ça marche](#comment-ça-marche)
- [OpenDive et ChatGPT Skydive](#opendive-et-chatgpt-skydive)
- [Feuille de route](#feuille-de-route)
- [Questions fréquentes](#questions-fréquentes)
- [Contribuer](#contribuer)
- [Licence, marques et affiliation](#marques-et-affiliation)

## Ce qu'il sait faire

OpenDive est un petit panneau flottant. Vous demandez en langage courant, à l'écrit ou à la voix, dans l'un de trois
modes :

| Mode | Ce que fait l'agent | Exemple |
|---|---|---|
| **Agir** | Fait la tâche à la souris et au clavier, et demande avant une action sensible | « Ouvre l'éditeur de texte et écris un mot de remerciement. » |
| **Guider** | Ne touche à rien : numérote à l'écran où cliquer et explique chaque étape | « Montre-moi comment changer le fond d'écran. » |
| **Demander** | Répond aux questions sur ce qui est à l'écran, sans agir | « Que veut dire ce message d'erreur ? » |

Ce pour quoi il est conçu, et qu'il a fait lors d'essais automatisés sous Linux :

- **Utiliser les applications** : cliquer, taper du texte (accents compris), lancer des raccourcis, défiler, glisser,
  ouvrir et changer d'application. Exemple : « calcule 12 + 30 » dans la Calculatrice de GNOME.
- **Lire des pages entières** : sous Linux, l'agent lit le texte du document ou de la page web active par l'arbre
  d'accessibilité, suit un lien ou appuie sur un bouton par son numéro, ouvre une adresse et prend des notes. Exemple :
  trouver à quelle page et à quel rang un site apparaît sur un moteur de recherche de test (quatre pages lues, réponse
  vérifiée).
- **S'arrêter et le dire franchement** : quand plusieurs actions ne changent rien, il en est informé ; après
  12 étapes sans progrès, il s'arrête et dit ce qu'il a trouvé et ce qui l'a bloqué.
- **Vous demander** : une carte de question quand c'est ambigu, une carte de confirmation avant d'envoyer, supprimer,
  payer, saisir des identifiants, installer ou modifier les réglages du système.
- **Lancer vos skills** : `/explain-screen`, `/draft-email`… ou vos propres procédures `SKILL.md`.

<p align="center">
  <img src="docs/screenshots/readme-task-done-calculator.png" width="300"
       alt="Le panneau d'OpenDive après une tâche : la liste des étapes (Clicked plus, Clicked 3, Clicked equals) puis une carte verte « 12 + 30 = 42 » avec 7 étapes, 15 secondes et 7 appels au modèle.">
  &nbsp;
  <img src="docs/screenshots/readme-settings-models-per-role.png" width="470"
       alt="Réglages d'OpenDive, assistant de démarrage à l'étape Modèles : préréglages Economy, Quality, Fast et 100 % local, puis le choix du fournisseur et du modèle pour les rôles Orchestrator et Vision.">
</p>
<p align="center"><sub>À gauche : une tâche terminée (modèle de test scripté). À droite : l'assistant de premier lancement, un modèle par rôle.</sub></p>

## État actuel (préversion)

OpenDive fonctionne de bout en bout et il est testé comme un utilisateur s'en servirait, mais il est jeune. Ce
tableau dit ce qui est vérifié aujourd'hui ; l'audit contrôle par contrôle est dans
[docs/FEATURES-AUDIT.md](docs/FEATURES-AUDIT.md) (en anglais) et l'historique des versions dans
[CHANGELOG.fr.md](CHANGELOG.fr.md).

« Testé » veut dire : la vraie application, pilotée avec la vraie souris et le vrai clavier dans une session privée
sans écran (X11 avec Xvfb, ou GNOME Shell sous Wayland sans écran), face à un modèle scripté ou à la vraie API d'OpenAI.

| Domaine | État |
|---|---|
| Boucle de l'agent : Agir, Guider, Demander ; clics, saisie, touches, défilement, applications ; lecture de page ; contrôle de progression | **Fonctionne.** Testé avec un modèle scripté et avec de vrais modèles OpenAI (`gpt-5.4-mini`, `gpt-6.1-terra`). |
| Sécurité : niveaux d'autonomie (supervisé, semi-pilote automatique, pilote automatique complet), cartes d'autorisation, Stop, pause quand vous bougez la souris, limite d'étapes, plafonds de budget, applications bloquées | **Fonctionne.** Testé (modèle scripté et vrais modèles OpenAI). Les listes d'applications ne peuvent pas être appliquées sous GNOME Wayland (pas de liste des fenêtres). |
| Linux, X11 | **Fonctionne.** Plateforme de référence. |
| Linux, GNOME sous Wayland | **Fonctionne, avec des limites.** L'application tourne via XWayland et agit par l'interface de bureau à distance de GNOME, sans fenêtre d'autorisation. Écran principal seulement, voir [docs/WAYLAND.md](docs/WAYLAND.md). Développé sous Ubuntu avec GNOME sous Wayland. |
| Autres bureaux Wayland (KDE Plasma, Sway, Hyprland…) | **Pas encore pris en charge.** Utilisez une session X11. |
| Windows, macOS | **Expérimental, testé uniquement sur des machines virtuelles d'intégration continue.** Sur les machines Windows, macOS (Apple silicon) et macOS (Intel) de GitHub, l'application se compile, s'installe (NSIS / MSI, dmg), réussit son autotest natif (capture, souris et clavier, liste des fenêtres, arbre d'accessibilité, trousseau, raccourcis) et mène à bien une tâche scriptée qui clique et tape dans une autre fenêtre. Jamais utilisée sur un vrai PC ou Mac : micros, écrans Retina et multi-écrans et vraies demandes d'autorisation non testés ; versions non signées. Détails et problèmes ouverts : [docs/PORTING.md](docs/PORTING.md). Retours bienvenus. |
| OpenAI (discussion, vision, voix) | **Testé avec une vraie clé.** |
| Anthropic, Google, OpenRouter, Mistral, DeepSeek, Groq et les autres préréglages | **Construits, pas encore essayés avec une vraie clé** (testés contre un faux serveur compatible OpenAI). Vos retours sont bienvenus. |
| Modèles locaux (Ollama, LM Studio) | **Se connectent et appellent les outils.** Un petit modèle (4B, sur processeur) a répondu en mode Demander mais n'a réussi aucune tâche d'action ; les modèles locaux plus gros n'ont pas été essayés. |
| Voix : toucher pour parler, mode conversation, isolation de la voix | **Fonctionne sur un banc de test** (micro et haut-parleur virtuels, vraie reconnaissance et vraie synthèse vocales d'OpenAI). Les vrais micros varient : vos retours sont bienvenus. |
| Voix : mot d'activation | **Expérimental.** |
| Modèle vocal temps réel (parole à parole) | **Non construit.** La voix passe par la reconnaissance, l'agent, puis la synthèse. |
| Mode vidéo (images en continu) | **En partie construit**, pas testé de bout en bout. |
| Installeurs (`install.sh`, `.deb`, AppImage, `.rpm` ; `.dmg`, `.exe`, `.msi`), lanceur npm | **Construits et testés par la chaîne de publication** sur des étiquettes de préversion : `install.sh` dans des conteneurs propres Ubuntu 24.04, Debian 13, Fedora 42, Arch et openSUSE Tumbleweed (conseil exact sur les bibliothèques manquantes, installation, `opendive --version`, relance, désinstallation) et un refus clair sur Ubuntu 22.04 (glibc trop ancienne) ; sous Ubuntu, l'application installée passe l'autotest complet du bac à sable X11 et le lanceur npm l'installe. Les paquets `.deb` et `.rpm` et les installeurs macOS / Windows d'une version sont construits mais pas installés par ce test. Pas encore publiés : aucune version publique, rien sur npm. |
| Client MCP, zones masquées, masquage des données personnelles, mémoire longue, mise à jour automatique | **Non construits.** Voir la [feuille de route](docs/ROADMAP.md). |

## Démarrage rapide

Choisissez votre système. Les installeurs sont sur la page de la
[dernière version](https://github.com/georgesmomo/opendive/releases/latest) (si elle n'affiche encore aucune version,
[compilez depuis les sources](#compiler-depuis-les-sources)). Aucun compte n'est nécessaire : vous apportez une clé
d'API, ou un modèle local.

| Système | État | Comment |
|---|---|---|
| **Linux** | Plateforme de référence | [Une commande](#linux), ou un `.deb` / `.rpm` / AppImage |
| **Windows** 10 / 11 | Expérimental, non signé | [Installeur `-setup.exe`](#windows) |
| **macOS** 12+ | Expérimental, non signé | [`.dmg`](#macos), Apple silicon ou Intel |

### Linux

Pour x86-64 avec la glibc 2.39 ou plus récente : Ubuntu 24.04+, Debian 13+, Fedora 40+, Arch, openSUSE Tumbleweed.
Sans sudo ni outils de compilation :

```sh
curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh
```

Lancez ensuite **OpenDive** depuis le menu des applications, ou tapez `opendive`.

- Le script télécharge la dernière version, vérifie son SHA-256, l'installe dans votre dossier personnel avec une
  entrée de menu et l'icône, et donne le paquet exact à installer s'il manque une bibliothèque système.
- Mise à jour : relancez la même commande. Désinstallation : ajoutez `-s -- --uninstall` après `sh`.
- Vous préférez un paquet ? Téléchargez `opendive_<version>_amd64.deb` (`sudo apt install ./opendive_*_amd64.deb`),
  `opendive-<version>-1.x86_64.rpm` ou l'AppImage sur la page de la version.
- Ubuntu 22.04, Debian 12 et ARM ne sont pas couverts par les installeurs : le script le dit et renvoie vers la
  [compilation depuis les sources](#compiler-depuis-les-sources).

### Windows

Windows 10 ou 11, 64 bits. **Expérimental** : ces versions passent leurs tests sur des machines virtuelles
d'intégration continue mais n'ont pas encore servi sur un vrai PC, et elles ne sont pas signées.

1. Sur la page de la [dernière version](https://github.com/georgesmomo/opendive/releases/latest), téléchargez
   **`OpenDive_<version>_x64-setup.exe`**.
2. Lancez-le. Windows SmartScreen affiche « Windows a protégé votre ordinateur » parce que l'installeur n'est pas
   signé : cliquez sur **Informations complémentaires**, puis **Exécuter quand même**. L'installation se fait pour
   votre utilisateur seulement, sans droits d'administrateur.
3. Lancez **OpenDive** depuis le menu Démarrer.

Un `.msi` (`OpenDive_<version>_x64_en-US.msi`) est aussi fourni pour un déploiement géré, par machine. OpenDive ne
peut pas cliquer dans les fenêtres lancées en administrateur (invites UAC, terminal administrateur) : Windows
l'interdit. [En savoir plus sur Windows](docs/INSTALL.md#windows) (en anglais).

### macOS

macOS 12 ou plus récent. **Expérimental** : testé seulement sur des machines virtuelles d'intégration continue, non
signé avec un identifiant de développeur Apple et non notarié.

1. Sur la page de la [dernière version](https://github.com/georgesmomo/opendive/releases/latest), téléchargez
   **`OpenDive_<version>_aarch64.dmg`** pour Apple silicon (M1 et suivants) ou **`OpenDive_<version>_x64.dmg`** pour
   un Mac Intel.
2. Ouvrez le `.dmg` et glissez **OpenDive** dans **Applications**.
3. Double-cliquez sur OpenDive : macOS refuse la première fois. Ouvrez **Réglages Système → Confidentialité et
   sécurité**, descendez jusqu'au message sur OpenDive et cliquez sur **Ouvrir quand même**. (Si macOS dit que l'app
   « est endommagée », lancez `xattr -dr com.apple.quarantine /Applications/OpenDive.app` dans le Terminal.)
4. Quand macOS le demande, autorisez **Enregistrement de l'écran**, **Accessibilité** et **Microphone** dans Réglages
   Système → Confidentialité et sécurité, puis quittez et rouvrez OpenDive.

[En savoir plus sur macOS](docs/INSTALL.md#macos) (en anglais).

### Premier lancement (tous les systèmes)

1. Cliquez sur **Configurer**, choisissez un fournisseur et **collez une clé d'API** (OpenAI, Anthropic, Google,
   OpenRouter…), ou choisissez un Ollama local. Cliquez sur **Terminer**.
2. Tapez ou dites ce que vous voulez. Commencez en mode **Guider** ou **Demander** pour voir comment il lit votre
   écran avant de le laisser agir.
3. La pastille à côté de Agir / Guider / Demander règle sa liberté d'action : **Supervisé**, **Semi-pilote
   automatique** (par défaut) ou **Pilote automatique complet**.

Raccourcis par défaut :

| | Linux | Windows | macOS |
|---|---|---|---|
| Afficher ou masquer le panneau | `Ctrl+Espace` | `Ctrl+Espace` | `Option+Espace` |
| Parler (maintenir) | `Ctrl+Maj+Espace` | `Ctrl+Maj+Espace` | `Contrôle+Maj+Espace` |
| Arrêter l'agent | `Ctrl+Maj+Échap` | `Ctrl+Alt+Échap` | `Contrôle+Maj+Échap` |

`Échap` `Échap` dans le panneau arrête aussi. Sous GNOME Wayland, associez des raccourcis personnalisés de GNOME à
`opendive --toggle` et `opendive --stop` ([comment](docs/WAYLAND.md)). `npx opendive` fonctionnera quand le lanceur
sera sur npm. Tout le reste : [docs/INSTALL.md](docs/INSTALL.md) (en anglais) et le guide de test en français
[docs/TESTING.fr.md](docs/TESTING.fr.md).

### Compiler depuis les sources

Pour contribuer, ou sur un système non pris en charge (ARM, distribution plus ancienne). Prérequis : **Node.js 22+**,
**Rust 1.94+** et les paquets système listés dans [scripts/README.md](scripts/README.md) (WebKitGTK 4.1, GTK 3,
AT-SPI, PipeWire, bibliothèques X11 et Wayland…). Ce fichier décrit aussi une installation **sans sudo**.

```sh
git clone https://github.com/georgesmomo/opendive.git
cd opendive
npm ci
source scripts/dev-env.sh                                         # cargo dans le PATH, compilation dans ~/.cache/opendive/target
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # build de débogage, interface incluse
scripts/run-debug.sh                                              # le lancer (ajoute un lanceur pour que le dock affiche l'icône)
```

`npm run dev` lance plutôt une version de développement à rechargement à chaud. `scripts/bundle.sh` produit un `.deb`
et une AppImage de version finale.

## Votre modèle, ou un modèle local

OpenDive ne dépend d'**aucun fournisseur de LLM**. Chaque **rôle** reçoit un modèle, de n'importe quel fournisseur, et
vous pouvez les mélanger :

| Rôle | Travail | Il lui faut |
|---|---|---|
| Orchestrateur | Comprend la demande, planifie, appelle les outils | L'appel d'outils |
| Vision | Lit les captures d'écran | Des images en entrée (vide = l'orchestrateur) |
| Rapide | Petites décisions et résumés | La vitesse |
| Reconnaissance et synthèse vocales | La voix | N'importe quel service vocal, en ligne ou sur l'appareil |

**Fournisseurs préréglés :** OpenAI, Anthropic (Claude), Google (Gemini), DeepSeek, OpenRouter, Mistral, xAI (Grok),
Groq, Together AI, Fireworks AI, Cerebras, Perplexity (rôle rapide seulement), Azure OpenAI, **Ollama** et
**LM Studio** (en local, sans clé), ElevenLabs, Deepgram et Cartesia (voix), voix sur l'appareil (Whisper,
Supertonic 3, Silero), et **tout point d'accès compatible OpenAI** (vLLM, LiteLLM, serveur llama.cpp, votre passerelle).

- Chaque sélecteur de rôle ne propose que les modèles capables de le tenir, les recommandés d'abord ; un bouton
  **Tester** envoie une toute petite vraie requête par rôle. Un rôle de discussion lié à un modèle qui ne peut pas
  faire ce travail (un modèle vocal temps réel, par exemple) est signalé, avec une correction en un clic.
- Un modèle texte seul (DeepSeek, par exemple) peut être l'orchestrateur si vous ajoutez un modèle de vision, qui lui
  décrit l'écran.
- Le coût de chaque tâche est estimé d'après les prix publics ; un prix inconnu est affiché comme inconnu, jamais
  comme gratuit. Des plafonds de dépense facultatifs, par session et par jour, arrêtent l'agent.
- Tout en local : Ollama ou LM Studio pour les modèles, Whisper et Supertonic 3 sur l'appareil pour la voix. Rien ne
  sort de la machine, mais les petits modèles locaux ne savent pas encore bien utiliser un ordinateur.

Détails, valeurs par défaut et configurations conseillées : [docs/PROVIDERS.md](docs/PROVIDERS.md) (en anglais).

## Confidentialité et sécurité

**Ce qui sort de votre machine :** seulement ce dont l'agent a besoin, et seulement vers les fournisseurs que **vous**
avez configurés : des captures d'écran (par défaut la fenêtre active, réduite et compressée, et seulement quand
quelque chose a changé), le texte des éléments à l'écran lu dans l'arbre d'accessibilité, votre demande et la
conversation, et, pour la voix, votre parole enregistrée et le texte à prononcer. Avec des fournisseurs locaux, rien ne
quitte l'ordinateur. Les requêtes vers OpenAI partent avec `store: false`.

**Ce qui ne sort jamais :** rien n'est envoyé au projet OpenDive. **Aucune télémétrie** (le réglage est verrouillé sur
« désactivé »), aucun compte, aucun serveur à nous. Les clés d'API restent dans le trousseau du système (ou, s'il est
inaccessible, dans un fichier lisible par vous seul, non chiffré). Le fichier journal local décrit chaque étape
(action, application, durée) mais jamais ce que vous tapez ni ce que montre l'écran. Détails :
[docs/PRIVACY.md](docs/PRIVACY.md).

**Vous gardez la main :**

- **Trois niveaux d'autonomie**, toujours visibles dans le panneau à côté de Agir / Guider / Demander :
  - **Supervisé** : il demande avant chaque action qui modifie quelque chose (regarder et lire ne demandent jamais).
  - **Semi-pilote automatique** (par défaut) : il agit seul et ne demande qu'avant les actions sensibles, décidées par
    les règles d'OpenDive et non par ce que dit le modèle : supprimer ou écraser, envoyer, publier, payer, identifiants,
    installer, réglages du système, et commandes shell qui modifient quelque chose. Une commande tapée dans un terminal
    est jugée une seule fois, quand elle s'exécute : `ls ~` ne demande jamais, `rm -rf ~/x` demande une fois, avec la
    commande entière sur la carte.
  - **Pilote automatique complet** : il ne demande jamais. Activé délibérément (un avertissement la première fois,
    jamais un bouton par défaut, un « oui » prononcé à la voix), pour cette tâche, cette conversation ou jusqu'à ce que
    vous le coupiez, avec une limite de temps facultative. Une bande orange dans le panneau et un bord d'écran orange
    montrent qu'il est actif.
  Les cartes d'autorisation se répondent par Autoriser, Autoriser pour cette tâche, Toujours autoriser ce type (à
  retirer dans Réglages → Sécurité, jamais pour les paiements ni les mots de passe) ou Refuser ; en mode vocal, « oui »,
  « oui pour toute la tâche » ou « non ».
- **Stop** à tout moment : le bouton Stop rouge, `Échap` `Échap`, un raccourci global, `opendive --stop`, ou
  « arrête » dit à voix haute en mode vocal.
- **Reprise en main** : bougez la souris pendant une action et l'agent se met en pause ; il reprend après quelques
  secondes d'inactivité, ou reste en pause si vous le choisissez.
- **Limites** : 50 étapes par tâche par défaut, plafonds de budget facultatifs, gestionnaires de mots de passe bloqués
  par défaut (toujours bloqués en pilote automatique complet sauf si vous levez la liste), journal d'audit de chaque
  action et du niveau d'autonomie de chaque tâche dans l'historique local. Ces limites valent à tous les niveaux.
- **Injection de consignes** : le texte lu à l'écran ou dans une page web est transmis au modèle comme une donnée,
  jamais comme une consigne, à tous les niveaux. Sous le pilote automatique complet, les actions sensibles exigent
  toujours votre accord ; en pilote automatique complet rien ne demande, donc une page qui trompe le modèle peut le
  faire agir. Cela réduit le risque sans le supprimer. Lisez [SECURITY.md](SECURITY.md).

## Voix

- **Toucher pour parler** sur le bouton micro, **appuyer pour parler** avec `Ctrl+Maj+Espace`, et un **mode
  conversation** (« Passer à la voix ») : écoute, transcription, action, réponse à voix haute, nouvelle écoute.
  Semi-duplex par défaut, pour que les haut-parleurs ne soient pas pris pour vous.
- **Isolation de la voix** sur l'appareil (suppression du bruit RNNoise et filtre de voix proche) : le clavier, la
  musique, la télévision ou des personnes plus éloignées ne déclenchent pas de demande ; votre propre voix est jugée
  par rapport à son niveau habituel, appris au fil des tours, même quand vous parlez plus doucement. Parlez quand vous
  voulez : une phrase dite pendant une tâche devient une nouvelle consigne pour elle, « arrête », « attends »,
  « reprends », oui et non restent des commandes (ou, en option, seulement les commandes).
- Dans la bande vocale, **couper le micro** (la tâche continue) et **couper les réponses parlées** (l'agent répond
  par écrit et vous continuez à parler), deux choix mémorisés.
- **Moteurs vocaux** : tout point d'accès de transcription et de synthèse compatible OpenAI, Groq, Deepgram,
  ElevenLabs, ou entièrement sur l'appareil (Whisper, Supertonic 3, détection de voix Silero ; téléchargés à la
  demande). La langue parlée suit par défaut celle de votre bureau, quelle que soit la langue de l'interface.
- **Langues de l'interface** : anglais (par défaut sur tous les systèmes), français, espagnol, portugais (Brésil),
  allemand, italien, chinois simplifié, japonais, coréen, hindi, russe et arabe (de droite à gauche). Changez-la dans
  Réglages → Général → « Language · Langue », ou dès le premier écran de la configuration — le changement est
  immédiat, sans redémarrage. Les commandes vocales (stop, attends, reprends, oui, non, coupe le micro) sont
  comprises dans toutes. L'anglais et le français sont écrits par le projet ; **les dix autres sont des traductions
  automatiques, pas encore relues par des locuteurs natifs** : si un mot est faux, bizarre ou coupé,
  [ouvrez un ticket](https://github.com/georgesmomo/opendive/issues) avec une capture, ou corrigez le fichier
  vous-même — ajouter ou corriger une langue ne demande que des fichiers de données
  ([docs/TRANSLATING.md](docs/TRANSLATING.md)).
- **Pas encore là** : un modèle vocal temps réel parole à parole (le type de modèle qu'utilise Skydive), et un mot
  d'activation fiable (expérimental).

## Skills

Un skill est un fichier Markdown qui apprend à l'agent une procédure répétable, au format ouvert
[Agent Skills](https://agentskills.io) avec quelques extensions (paramètres, applications autorisées, autonomie,
raccourci). C'est du texte seulement : aucun code ne s'exécute. On le lance par `/<id-du-skill>`, une phrase
déclencheuse ou un raccourci.

```markdown
---
name: Rapport hebdomadaire
description: Prépare le rapport des ventes de la semaine à partir de l'export du CRM.
triggers: [rapport hebdo, /rapport]
apps: [firefox, libreoffice]
autonomy: confirm-sensitive
---
1. Télécharge l'export de la semaine dernière depuis le CRM.
2. Remplis le modèle de rapport et vérifie les totaux.
3. Ne l'envoie jamais : arrête-toi et montre-le-moi.
```

Six skills intégrés sont fournis (expliquer l'écran, montre-moi comment, rédiger un courriel, remplir un formulaire
depuis le presse-papiers, renommer des fichiers, notes de réunion ; leurs textes sont en anglais). Écrivez les vôtres
dans Réglages → Skills ou importez un dossier. Guide : [docs/SKILLS.md](docs/SKILLS.md).

## Comment ça marche

```
 vous ──voix/texte──▶ panneau (React) ──▶ cœur de l'agent (TypeScript) ──▶ vos fournisseurs de modèles
                                             │   ▲
                       observer : capture, arbre d'accessibilité, texte de la page
                                             ▼   │
                     couche native (Rust, Tauri v2) : capture, souris/clavier, accessibilité, audio
```

À chaque étape : observer l'écran (capture plus l'arbre d'accessibilité dessiné en repères numérotés, pour que le
modèle puisse dire « clique sur l'élément 12 »), demander au modèle, vérifier l'action contre les règles de sécurité,
agir, regarder à nouveau. Le cœur est en TypeScript pur et tourne contre une fausse plateforme dans les tests ; les
crates natifs (`od-screen`, `od-input`, `od-a11y`, `od-audio`) gèrent X11, l'interface de bureau à distance de Mutter
(GNOME), AT-SPI et l'audio. Architecture : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## OpenDive et ChatGPT Skydive

Skydive est l'interface de commande de l'ordinateur, à la voix et au texte, de l'application de bureau ChatGPT,
lancée le 14 décembre 2026. La colonne Skydive reprend [l'annonce d'OpenAI](https://openai.com/index/meet-skydive/)
(lue le 18 décembre 2026) et a pu changer depuis.

| | OpenDive | ChatGPT Skydive |
|---|---|---|
| Code source | Open source (MIT) | Fermé |
| Systèmes | Linux (X11, GNOME sous Wayland). Windows et macOS : expérimentaux, testés uniquement sur machines virtuelles | macOS ; Windows annoncé « bientôt » |
| Qui peut l'utiliser | Tout le monde | ChatGPT Pro (hors EEE, Royaume-Uni et Suisse au lancement) et Business Premium |
| Prix et limites | Logiciel libre ; vous payez votre fournisseur de modèles, ou rien avec un modèle local. Plafonds de budget facultatifs | Inclus dans ces offres, sur les quotas hebdomadaires de ChatGPT et Codex (d'environ 3 à 25 heures par semaine selon l'offre et la vitesse) |
| Modèle | À votre choix, par rôle : n'importe quel fournisseur ou un modèle local | La famille GPT-6 d'OpenAI |
| Comment il voit l'écran | Des captures quand quelque chose change, plus l'arbre d'accessibilité et le texte des pages | Un flux vidéo en direct de tout le bureau |
| Voix | Reconnaissance, agent, synthèse ; pas encore de modèle vocal temps réel | Audio temps réel natif |
| Avant une action risquée | Une carte de confirmation explicite ; applications bloquées | Une pause de quelques secondes avant des actions comme envoyer un message ou supprimer des fichiers |
| Reprendre la main, arrêter | Bouger la souris met en pause ; Stop, `Échap` `Échap`, raccourci | Bouger la souris rend la main ; Stop, Échap deux fois |
| Extensible | Skills (`SKILL.md`), tout point d'accès compatible OpenAI | Non documenté |
| Vitesse | Plus lent : une boucle capture, appel au modèle, action (quelques secondes par appel avec les modèles OpenAI testés) | Conçu pour la vitesse ; OpenAI annonce qu'il est bien plus rapide que son ancienne utilisation de l'ordinateur |

Si vous êtes sur Mac avec ChatGPT Pro et voulez l'expérience la plus rapide, Skydive est fait pour ça. OpenDive
s'adresse aux utilisateurs de Linux, à ceux qui veulent choisir ou héberger eux-mêmes le modèle, confier leurs
captures au fournisseur de leur choix, travailler dans une région que Skydive ne couvre pas, ou lire et modifier le
code.

## Feuille de route

Ensuite : validation sous Windows et macOS, la première version publiée (Linux d'abord), les autres bureaux Wayland
via xdg-desktop-portal, de vrais essais avec d'autres fournisseurs et des modèles locaux, puis les outils MCP, les
zones masquées et le masquage des données personnelles, le multi-écran, la mise à jour automatique et un moteur vocal
temps réel. Listes détaillées : [docs/ROADMAP.md](docs/ROADMAP.md).

## Questions fréquentes

**Existe-t-il une alternative open source à ChatGPT Skydive ?**
Oui, OpenDive en est une : un agent de bureau sous licence MIT qui voit votre écran et utilise la souris et le
clavier, avec le modèle de votre choix. Il est plus lent que Skydive et n'a pas encore de modèle vocal temps réel ;
voir la [comparaison](#opendive-et-chatgpt-skydive).

**Fonctionne-t-il sous Linux ? Sous Wayland ?**
Oui, c'est sous Linux qu'il est développé et testé : X11, et GNOME sous Wayland avec des limites (écran principal
seulement, GNOME affiche son indicateur de partage d'écran, les raccourcis globaux passent par GNOME). KDE Plasma,
Sway et Hyprland sous Wayland ne sont pas encore pris en charge. [docs/WAYLAND.md](docs/WAYLAND.md)

**Fonctionne-t-il sous Windows ou macOS ?**
Pas encore officiellement. Chaque modification est compilée, installée et testée sur les machines virtuelles Windows
et macOS de GitHub, où l'application capture l'écran, clique et tape dans d'autres fenêtres et mène à bien une tâche
scriptée. Personne ne l'a encore utilisée sur un vrai PC ou Mac, et les versions ne sont pas signées (SmartScreen sous
Windows et Gatekeeper sous macOS avertissent). Si vous pouvez tester, [docs/PORTING.md](docs/PORTING.md) donne la
liste de vérification et ce qui est déjà prouvé.

**Puis-je utiliser ma propre clé d'API OpenAI, Claude, Gemini ou OpenRouter ?**
Oui. Ajoutez le fournisseur dans l'assistant de premier lancement et collez votre clé ; elle est rangée dans le
trousseau du système. Seul OpenAI a été testé avec une vraie clé pour l'instant. Un abonnement ChatGPT, Claude ou
Gemini n'est pas une clé d'API et ne peut pas servir.

**Peut-il fonctionner hors ligne avec Ollama ?**
Oui : Ollama ou LM Studio pour les modèles, Whisper et Supertonic sur l'appareil pour la voix, sans aucun appel en
ligne. Sachez que les petits modèles locaux se débrouillent mal aujourd'hui pour utiliser un ordinateur ; les modèles
de vision plus gros qui savent appeler des outils sont la meilleure piste et n'ont pas été évalués ici.

**Est-ce prudent de laisser un agent d'IA piloter mon ordinateur ?**
Plus prudent qu'un agent naïf, jamais sans risque. En semi-pilote automatique (le réglage par défaut), les actions
sensibles demandent votre accord ; vous pouvez arrêter ou reprendre la main à tout moment, les gestionnaires de mots
de passe sont bloqués et chaque action est journalisée en local. Le pilote automatique complet supprime les
confirmations, c'est son principe : réservez-le aux tâches que vous confieriez à quelqu'un sans surveiller, de
préférence « pour cette tâche seulement », et pas sur des comptes importants. Commencez en mode Guider ou Demander, ou
en Supervisé, pour voir comment il travaille avant de le laisser agir seul.

**Quelles données quittent mon ordinateur ?**
Des captures d'écran, le texte à l'écran, vos demandes et, pour la voix, votre parole, envoyés seulement aux
fournisseurs de modèles que vous avez choisis. Rien ne va au projet. [docs/PRIVACY.md](docs/PRIVACY.md)

**Combien ça coûte ?**
L'application est gratuite. Les modèles en ligne coûtent ce que votre fournisseur facture au jeton (chaque tâche
affiche son coût estimé) ; les modèles locaux ne coûtent rien. Vous pouvez fixer un plafond de dépense par session et
par jour.

**En quoi est-ce différent de browser-use, Open Interpreter ou cua ?**
browser-use est une bibliothèque qui pilote un navigateur web, Open Interpreter exécute du code sur votre ordinateur,
et cua fournit des bacs à sable et des pilotes pour construire des agents. OpenDive est une application de bureau
pour l'utilisateur final, qui agit dans vos vraies applications, avec un panneau, la voix, des confirmations et un
modèle par rôle.

**OpenDive est-il affilié à OpenAI ?**
Non. Voir plus bas.

Plus de réponses (en anglais) : [docs/FAQ.md](docs/FAQ.md).

## Contribuer

Les contributions les plus utiles aujourd'hui : tester sous Windows et macOS, essayer d'autres fournisseurs et des
modèles locaux, les traductions et les skills. Commencez par [CONTRIBUTING.md](CONTRIBUTING.md) (compilation, tests,
suites de bout en bout en bac à sable, style des commits) et [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Questions :
[SUPPORT.md](SUPPORT.md). Merci de respecter le [code de conduite](CODE_OF_CONDUCT.md) et de signaler les failles en
privé ([SECURITY.md](SECURITY.md)).

OpenDive s'appuie sur [Tauri](https://tauri.app), le [Vercel AI SDK](https://ai-sdk.dev), [React](https://react.dev),
[shadcn/ui](https://ui.shadcn.com), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), RNNoise via
[nnnoiseless](https://github.com/jneem/nnnoiseless), et le format ouvert [Agent Skills](https://agentskills.io).

## Marques et affiliation

OpenDive est publié sous [licence MIT](LICENSE).

OpenDive est un projet open source indépendant. Il n'est **ni affilié à OpenAI, Anthropic, Google, Microsoft** ou
tout autre fournisseur de modèles, **ni approuvé ou parrainé par eux**. OpenAI, ChatGPT et Skydive sont des marques
d'OpenAI ; Claude est une marque d'Anthropic ; Gemini est une marque de Google ; les autres noms appartiennent à leurs
propriétaires. Ils ne sont cités que pour décrire la compatibilité et comparer. OpenDive n'utilise aucun de leurs
logos ni de leurs visuels.
