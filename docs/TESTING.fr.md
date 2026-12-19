# Guide de test manuel d'OpenDive

Ce guide t'accompagne pour essayer OpenDive à la main sur cette machine (Ubuntu 26.04, GNOME Wayland, aucune clé API configurée, chaîne d'outils installée sans sudo). Suis les sections dans l'ordre : les scénarios vont du plus simple au plus difficile.

**À lire avant de commencer**

- Tout ce qui a été vérifié automatiquement l'a été avec un **faux modèle scénarisé**, jamais avec un vrai. Aucun scénario ci-dessous n'est garanti avec un vrai modèle : c'est justement ce que tu vas découvrir. Un échec est une information utile, pas forcément un bug de l'application (le modèle choisi compte beaucoup).
- Sous Wayland, la capture est **toujours l'écran entier**. Avec un fournisseur cloud, tout ce qui est visible part chez lui : ferme les fenêtres sensibles (mails, gestionnaire de mots de passe, banque) avant de tester.
- Avant de tester avec une vraie clé payante, mets un **plafond de budget** : Réglages → Sécurité → Budget (par exemple 0,50 $ par session). Il est appliqué.
- Sans clé du tout : voir l'option Ollama local dans [Premier lancement](#premier-lancement).

Sommaire : [Démarrer](#démarrer) · [Premier lancement](#premier-lancement) · [Raccourci clavier sous GNOME Wayland](#raccourci-clavier-sous-gnome-wayland) · [Scénarios](#scénarios-à-essayer) · [Limites connues](#limites-connues) · [Jamais testé](#ce-qui-na-jamais-été-testé) · [Tests automatiques](#relancer-les-tests-automatiques) · [Remonter un problème](#remonter-un-problème)

## Démarrer

Dans un terminal :

```sh
cd <dossier-du-dépôt>/opendive
source scripts/dev-env.sh
OPENDIVE_LOG=debug ~/.cache/opendive/target/debug/opendive 2>&1 | tee ~/opendive.log
```

- Le binaire de débogage (environ 150 Mo, interface intégrée) se trouve dans `~/.cache/opendive/target/debug/opendive`. Pour le reconstruire après un changement de code : `npm run tauri -w @opendive/desktop -- build --debug --no-bundle`.
- **Version « installable »** : `scripts/bundle.sh` (environ 8 minutes à froid ; il vérifie d'abord `scripts/version.sh check`) produit un `.deb` et un AppImage dans `~/.cache/opendive/target/release/bundle/{deb,appimage}/`, **nommés d'après la version** (`opendive_<version>_amd64.deb`, `opendive_<version>_amd64.AppImage`, environ 103 Mo) ; il affiche leur taille et leur SHA-256. Le compte rendu final du build donne le chemin exact de la dernière version produite. Pour l'AppImage : `chmod +x` puis lancement ; s'il se plaint de FUSE, `APPIMAGE_EXTRACT_AND_RUN=1 ./opendive_<version>_amd64.AppImage`.
- **Quelle version ai-je lancée ?** `opendive --version` (ou `-V`) l'affiche sans ouvrir de fenêtre : `OpenDive 0.2.0 (dev, build 2026-12-18 17:20 UTC, no commit, linux x86_64)`. La même ligne est la première du journal de chaque lancement. Dans l'application : petite étiquette `v0.2.0` à côté du nom dans le panneau (badge `dev` sur un build de débogage), Réglages → À propos, pied de la barre latérale des Réglages, menu de la zone de notification. Procédure de publication : `docs/RELEASING.md`.
- **Ce qui doit apparaître** : un petit **panneau flottant en haut au centre de l'écran** (460 px de large, bandeau « Connectez un modèle pour commencer » avec un bouton « Configurer »), et une icône dans la zone de notification. Une capture d'écran du panneau dans ses différents états : `apps/desktop/screenshots/`.
- **Le rouvrir s'il est masqué** (depuis un autre terminal) : `~/.cache/opendive/target/debug/opendive --show` ou `--toggle`. La commande est transmise à l'instance qui tourne et rend la main aussitôt. Autres drapeaux : `--hide`, `--settings [page]` (par exemple `--settings voice`), `--stop`.
- **Les réglages** : icône d'engrenage du panneau, ou `--settings`. La fenêtre s'appelle « OpenDive Settings ».
- **Quitter** : menu de l'icône de zone de notification → « Quit OpenDive », ou `Ctrl+C` dans le terminal. Fermer le panneau ne quitte pas l'application.

**Où sont les choses** (Linux)

| Quoi | Où |
|------|----|
| Journaux | **Aucun fichier** : l'application écrit sur la sortie d'erreur du terminal (d'où le `tee` ci-dessus). `OPENDIVE_LOG=debug` les rend détaillés. |
| Réglages (sans secrets) | `~/.local/share/dev.opendive.app/settings.json` |
| Historique et journal d'audit | `~/.local/share/dev.opendive.app/history.sqlite3` (aussi visible dans Réglages → Historique) |
| Modèles vocaux téléchargés | `~/.local/share/dev.opendive.app/models/` |
| Skills à toi | `~/.config/dev.opendive.app/skills/<id>/SKILL.md` |
| Clés API | Trousseau du système (service `OpenDive`). **Repli** s'il est injoignable : `~/.config/dev.opendive.app/secrets.json`, réservé à ton utilisateur (0600) mais **en clair, non chiffré**. La page Réglages → Fournisseurs dit lequel est utilisé. |

### Repartir d'un premier lancement propre

1. Quitte OpenDive.
2. Supprime les réglages et l'historique, en gardant les modèles vocaux déjà téléchargés (environ 290 Mo) : dans `~/.local/share/dev.opendive.app/`, retire `settings.json` et `history.sqlite3*` ; et le dossier `~/.config/dev.opendive.app/` (skills, clé de repli). Pour tout effacer, retire simplement les deux dossiers `~/.config/dev.opendive.app` et `~/.local/share/dev.opendive.app`.
3. Une clé enregistrée dans le trousseau n'est pas dans ces dossiers. Avant de tout effacer, supprime-la proprement : Réglages → Fournisseurs → ouvrir le fournisseur → « Supprimer » (retire le fournisseur **et** sa clé), ou « Rétablir les valeurs par défaut » dans Réglages → Historique en cochant « Supprimer aussi les clés API stockées ». À défaut, l'entrée `OpenDive` se supprime dans « Mots de passe et clés » (Seahorse).
4. Relance : le bandeau « Connectez un modèle pour commencer » revient.

## Premier lancement

Au premier lancement, clique sur **« Configurer »** dans le panneau, ou envoie n'importe quel message : la fenêtre des réglages s'ouvre sur **Premiers pas**. L'assistant a huit étapes (Bienvenue, Fournisseur, Clé, Test, Modèles, Autorisations, Raccourcis, Terminé) avec les boutons « C'est parti », « Suivant », « Passer cette étape », « Passer la configuration » et « Terminer ». Tu peux tout passer et y revenir.

**1. Fournisseur.** Choisis selon ce que tu as :

| Tu as | Choisis | Remarques |
|-------|---------|-----------|
| Une clé **OpenRouter** | OpenRouter | Le plus simple : une seule clé, des modèles de plusieurs éditeurs, dont des modèles qui voient les images et gèrent les outils. |
| Une clé **OpenAI** ou **Anthropic** | OpenAI / Anthropic (Claude) | Un seul modèle récent suffit comme orchestrateur **et** comme vision. |
| Une clé **DeepSeek** | DeepSeek | Modèles **texte seulement** : il faut en plus un modèle de vision (voir plus bas). Moins bon choix pour un premier essai. |
| Rien (tout en local) | Ollama (local) | Aucune clé. Voir l'encadré Ollama ci-dessous. |

**2. Clé.** Colle la clé dans « Clé API » (« Collez votre clé API »), puis « Enregistrer la clé » : le message « Clé enregistrée » apparaît. La page précise où elle est stockée (trousseau, ou fichier local avec un avertissement).

**3. Test.** Clique sur « Tester la connexion ». **Un test réussi** affiche « Connecté », la latence (« 450 ms ») et « N modèles disponibles ». En cas d'échec, « Échec de la connexion » est suivi d'une indication : clé invalide, URL de base à vérifier (souvent un `/v1` final), serveur local non lancé, quota épuisé, limite de débit. Tu peux continuer malgré l'échec et corriger plus tard dans Réglages → Fournisseurs.

**4. Modèles.** Soit un préréglage en un clic (Économique, Qualité, Rapide, 100 % local), soit à la main : pour **Orchestrateur**, choisis le fournisseur puis un modèle (« Parcourir » liste ce que le fournisseur propose, avec des pastilles **vision**, **outils**, **raisonnement** et le prix).

- Le modèle d'orchestrateur **doit avoir la pastille « outils »** (appel d'outils) : sinon l'application affiche « Cet orchestrateur ne gère pas l'appel d'outils » et ne peut ni cliquer ni écrire.
- Il doit aussi **voir les images** (« vision »). Laisse alors « Vision » sur « Le même que l'orchestrateur ».
- **Avec un modèle texte seulement (DeepSeek, par exemple)**, l'application avertit « L'orchestrateur ne sait pas voir les images » : choisis dans le rôle **Vision** un modèle d'un autre fournisseur qui lit les images (il décrira l'écran à l'orchestrateur). Sans cela, l'agent n'a que l'arbre d'accessibilité, ce qui est très limité (et nul sur les apps Wayland natives, voir plus bas).
- Les noms suggérés dans l'application (par exemple `anthropic/claude-sonnet-5.5`, `openai/gpt-5.5`, `google/gemini-3.5-flash` sur OpenRouter) vieillissent : fie-toi à la liste « Parcourir » du jour.
- Laisse les rôles Reconnaissance vocale et Synthèse vocale vides pour l'instant.

**5. Autorisations.** Quatre lignes (Capture d'écran, Contrôle de la souris et du clavier, Accessibilité, Microphone) avec l'état « Accordée », « Non accordée », « Inconnue » ou « Inutile ». Sous GNOME Wayland aucun dialogue n'est attendu ; un état « Inconnue » ou « Inutile » n'est pas bloquant. Note ce que tu vois, c'est une information (jamais vérifié sur ta machine réelle).

**6. Raccourcis.** Les valeurs par défaut sont `Ctrl+Espace` (panneau), `Ctrl+Maj+Espace` (push-to-talk), `Ctrl+Maj+Échap` (stop). **Sous Wayland, elles ne fonctionnent pas au-dessus des fenêtres natives** : voir la section suivante. Le message « Les raccourcis sont enregistrés » ou « Certains raccourcis n'ont pas pu être enregistrés » s'affiche.

**7. Terminé.** « Vous êtes prêt. » propose d'ouvrir le panneau avec un exemple de tâche.

**Option sans clé : Ollama local.** Un Ollama privé existe peut-être déjà dans `~/.cache/opendive/ollama` (installé pendant le développement, port 11435, modèle `qwen3:4b` d'environ 2,4 Go sur disque). Vérifie : `curl http://127.0.0.1:11435/api/version`. S'il ne répond pas :

```sh
O=$HOME/.cache/opendive/ollama
OLLAMA_HOST=127.0.0.1:11435 OLLAMA_MODELS=$O/models LD_LIBRARY_PATH=$O/lib/ollama $O/bin/ollama serve
```

Dans OpenDive : fournisseur « Ollama (local) », **URL de base `http://127.0.0.1:11435/v1`** (pas le défaut 11434), « Tester la connexion », orchestrateur **`qwen3i-4t`** (variante sans raisonnement, 4 cœurs, contexte 8192 ; le `qwen3:4b` par défaut « réfléchit » pendant plus de dix minutes avant d'agir : à éviter). C'est un petit modèle **texte seulement**. Pour l'arrêter ensuite : `kill $(cat ~/.cache/opendive/ollama/serve.pid)`.

**Ce que ce petit modèle a donné lors de l'essai réel** (processeur seul, écran virtuel) : le mode Question a réussi (liste exacte des boutons de la calculatrice) ; « calcule 12 + 30 » et « tape une phrase » ont **échoué** (mauvais boutons puis boucle ; refus de taper dans un terminal qu'il ne « voit » pas). Compte 5 à 8 minutes pour la première étape, puis 1 à 3 minutes par étape. Il sert à vérifier que la chaîne locale fonctionne, pas à juger OpenDive : pour agir à l'écran, il faut un modèle plus fort et qui voit les images. Avec lui, reste en mode Question, et laisse l'option « effort de raisonnement » vide.

## Raccourci clavier sous GNOME Wayland

**Pourquoi.** OpenDive tourne via XWayland et enregistre ses raccourcis comme des prises de touches X11 : elles ne se déclenchent que lorsqu'une fenêtre d'OpenDive a le focus, jamais par-dessus une application Wayland native (calculatrice, éditeur de texte, Fichiers…). Un **raccourci personnalisé GNOME**, lui, est géré par GNOME et marche partout ; il lance une commande `opendive` qui transmet l'ordre à l'instance déjà ouverte. Le plus simple : Réglages → Raccourcis → « Ajouter un raccourci GNOME pour le panneau » (le bouton apparaît sous GNOME/Wayland ; il existe aussi à l'étape Raccourcis de l'assistant). Ce bouton n'a été vérifié que par des tests automatiques : s'il ne fait rien, crée le raccourci à la main comme ci-dessous, et signale-le.

1. Ouvre **Paramètres de GNOME → Clavier → Voir et personnaliser les raccourcis → Raccourcis personnalisés**, puis **+**.
2. **Nom** : `OpenDive afficher`. **Commande** (chemin complet, obligatoire car le binaire n'est pas dans le `PATH`) :
   `/home/<utilisateur>/.cache/opendive/target/debug/opendive --toggle` (remplace `/home/<utilisateur>` par ton dossier personnel, que donne `echo $HOME`)
   Clique sur « Définir le raccourci » et appuie sur ta combinaison (par exemple `Ctrl+Espace` ; si GNOME l'utilise déjà pour changer de méthode de saisie, choisis `Super+Espace` ou `Ctrl+Alt+Espace`).
3. Ajoute un second raccourci : **Nom** `OpenDive stop`, **Commande** `/home/<utilisateur>/.cache/opendive/target/debug/opendive --stop`, par exemple sur `Ctrl+Maj+Échap`.
4. Optionnel (push-to-talk) : deux raccourcis `... --ptt-down` et `... --ptt-up`. GNOME ne signale que l'appui, pas le relâchement : ce sera « appuyer pour commencer, appuyer pour finir », pas « maintenir ». Plus simple : utilise le bouton micro du panneau.
5. **Vérifie** : appuie sur ton raccourci, le panneau doit apparaître / disparaître. Pour le stop, vérifie pendant un scénario ci-dessous.

Avec la version installée (`.deb` ou AppImage), remplace le chemin par celui de l'exécutable installé. Le bouton « Faire fonctionner les raccourcis partout » de Réglages → Raccourcis passe par le portail du bureau : jamais exercé sur une vraie machine, à essayer en bonus, mais les raccourcis personnalisés ci-dessus sont la méthode qui marche.

## Scénarios à essayer

Pour chacun : la phrase, ce que tu dois voir, que faire en cas d'échec. Les trois modes se choisissent avec les trois boutons à gauche du champ de saisie du panneau : **Agir**, la boussole (**Guider**), le point d'interrogation (**Demander**). Le panneau indique son état : Prêt, Réflexion, Action en cours, Votre accord est requis, En pause, Erreur. Sous Wayland, le panneau reste compact pendant que l'agent agit et apparaît dans les captures (le modèle est prévenu de l'ignorer).

Dans le fil de la conversation, chaque image envoyée au modèle est annoncée par une ligne « Capture (premier regard) · 1280×800 · 44 KB » : c'est le moyen de voir à quel moment et en quelle taille l'écran part.

### 1. Mode Demander sur l'écran actuel

Ouvre une fenêtre avec du texte (une page web, un document). Passe en mode **Demander**. Écris : « Qu'est-ce qu'il y a à l'écran ? »

- **Attendu** : état « Réflexion », une ligne « Capture (…) », puis une réponse textuelle qui décrit réellement ce qui est ouvert. La souris ne bouge pas.
- **Si une carte « Un problème est survenu » apparaît** : lis le message, puis Réglages → Fournisseurs → « Tester la connexion » (clé, quota, URL). Bouton « Réessayer ».
- **Si la réponse ne parle pas de ton écran** : le modèle ne voit pas les images. Réglages → Modèles : choisis un modèle avec la pastille « vision », ou définis un modèle de Vision.
- **Si rien ne se passe** : regarde le terminal (journal `debug`), et si la fenêtre des réglages s'est ouverte à la place, c'est qu'aucun orchestrateur n'est défini.

### 2. Ouvrir la calculatrice et calculer

Mode **Agir**. Écris : « Ouvre la calculatrice et calcule 12 fois 34 ».

- **Attendu** : la calculatrice s'ouvre, le curseur de l'agent se déplace, les boutons 1, 2, ×, 3, 4, = sont cliqués ; le résultat **408** s'affiche ; le panneau annonce la fin avec le nombre d'étapes et la durée.
- Vérifié automatiquement avec un modèle scénarisé (sur X11 : clic par repères d'accessibilité ; sous Wayland, sur une fenêtre native : clics par coordonnées d'écran). Avec un vrai modèle, la précision des clics dépend de sa vision : c'est le premier vrai test.
- **Si ça échoue** : clique sur Stop. Ouvre la calculatrice toi-même et demande : « Clique sur le bouton 7 de la calculatrice ». Si le clic tombe à côté, note de combien (haut, bas, gauche, droite) et le modèle utilisé ; essaie un modèle plus fort ou réduis la largeur de capture (scénario 10). Sous Wayland l'application native expose des coordonnées relatives à la fenêtre : le modèle doit viser d'après l'image seule.

### 3. Taper une phrase dans l'éditeur de texte

Ouvre « Éditeur de texte » (fenêtre vide, curseur dedans). Écris dans OpenDive : « Dans l'éditeur de texte, écris : Bonjour, ceci est un test avec des accents : é è à ç ê ô. »

- **Attendu** : le texte apparaît dans l'éditeur, accents compris, et **rien n'est tapé dans le panneau**.
- Sous Wayland, les caractères que ta disposition de clavier ne peut pas produire sont **collés via le presse-papiers** (ton presse-papiers est alors remplacé). Normal, ne marche pas dans un terminal.
- **Si le texte manque ou arrive tronqué** : note quels caractères et la longueur. **S'il apparaît dans le panneau** : le focus n'a pas été rendu à l'éditeur, à signaler (c'est justement ce que la stratégie « panneau non focalisable » devait éviter).

### 4. Une confirmation avant une action sensible

Le plus sûr pour déclencher la carte à coup sûr : Réglages → Sécurité → « Demander confirmation » → **« Avant chaque action »**. Redemande ensuite une tâche simple du scénario 2. Remets plus tard « Seulement pour les actions sensibles ».

Pour tester le vrai cas « sensible », prépare un fichier sans importance :

```sh
mkdir -p ~/opendive-test && echo essai > ~/opendive-test/poubelle.txt
```

puis, avec « Seulement pour les actions sensibles » : « Dans le gestionnaire de fichiers, supprime le fichier poubelle.txt du dossier opendive-test » (la suppression va à la Corbeille, récupérable).

- **Attendu** : la carte **« Autoriser cette action ? »** avec le détail de l'action et deux boutons **Autoriser (Y)** et **Refuser (N)** ; le panneau indique « Votre accord est requis » et **rien n'est exécuté avant ta réponse**. Teste d'abord **Refuser** : le fichier reste, l'agent est informé du refus. Redemande, puis **Autoriser** : l'action est exécutée.
- Clique sur les boutons ; les touches `Y` / `N` marchent aussi si le panneau a le focus.
- **Si l'action sensible s'exécute sans carte** : c'est le modèle qui déclare le caractère sensible de ses actions ; note-le, c'est une information importante. Les types contrôlés se règlent dans Réglages → Sécurité.

### 5. Stop et reprise de la souris

Lance une tâche un peu longue en mode Agir : « Dans l'éditeur de texte, écris les nombres de 1 à 40, un par ligne ».

- **Bouger la souris juste après l'envoi** (ce que tu fais naturellement après avoir cliqué sur Envoyer ou sur le micro) : **ne doit plus rien interrompre**. Avant le 17 décembre au soir, ce geste mettait la tâche en pause avant même sa première action (ligne `takeover: User took control (mouse)` une seconde après chaque message dans ton historique) : c'était le « il ne se passe rien ». Désormais, seuls comptent les mouvements faits **pendant que l'agent clique ou tape** (et la seconde et demie qui suit chaque action) ; tes clics dans OpenDive, les mouvements pendant qu'il réfléchit ou ouvre une application, et les deux secondes qui suivent Envoyer ou Reprendre ne comptent pas.
- **Un geste bref ne doit plus rien interrompre (18/12)** : si ta main bouge au moment où l'agent va cliquer, il **attend** qu'elle s'arrête (jusqu'à 4 s) puis agit ; un petit mouvement pendant son action ne compte pas (il faut un mouvement soutenu, environ une demi-seconde) ; si sa souris est bousculée, il refait le geste une fois quand la tienne est immobile.
- **Reprise de la souris** : pendant qu'il clique, bouge franchement la souris pendant une ou deux secondes. **Attendu** : pause immédiate, carte « En pause : vous avez pris la main » avec **« Reprise automatique dans 3 s… »**, **Rester en pause**, **Reprendre** et **Stop**. Lâche la souris : 3 s plus tard il **reprend tout seul** (« Vous avez pris la main ; l'agent a repris »). « Rester en pause » annule le compte à rebours (il attend alors Reprendre). Réglages → Sécurité → « Reprendre tout seul quand j'arrête » désactive la reprise automatique. Si tu cliques sur **Stop** dans la carte, elle devient « Vous avez pris la main ; la tâche a été arrêtée » et l'état affiche « Prêt · tâche arrêtée ».
- **Stop** : relance, puis clique sur le bouton rouge **Stop** du panneau : l'agent s'arrête (vérifié sur X11 et Wayland avec le faux modèle ; si une action est en cours au moment du clic, note si elle va jusqu'au bout).
- **Stop par commande** : dans un autre terminal, `~/.cache/opendive/target/debug/opendive --stop` (ou ton raccourci GNOME) doit aussi l'arrêter.
- **Limites Wayland** : `Échap` deux fois **ne marche pas** pendant que l'agent agit (le panneau n'a pas le focus) ; **taper au clavier ne met pas en pause** (la détection n'existe que pour la souris).

### 6. Mode Guider

Mode **Guider**. Écris : « Montre-moi comment changer le fond d'écran ».

- **Attendu** : le skill intégré « Show me how » s'active (étiquette « Skill : Show me how »), l'agent **ne clique sur rien**, explique l'étape dans le panneau et dessine des **annotations** (cercles, cadres, flèches, étiquettes numérotées) sur l'écran avec le curseur de l'agent, étape par étape.
- Le calque d'annotations n'a **jamais été vérifié sur ton vrai bureau Wayland** (seulement en tests d'interface). S'il est invisible, ne conclus pas que le mode est cassé : le texte du guide reste dans le panneau ; signale-le, c'est une information importante.

### 7. Un skill intégré avec `/`

Dans le champ de saisie, tape `/` : la liste des skills apparaît. Choisis `/explain` (« Explain this screen ») ou écris `/explain`. D'autres : `/howto`, `/email`, `/fillform`, `/rename`, `/notes`. On peut aussi les déclencher par une phrase (« explique cet écran »).

- **Attendu** : l'étiquette « Skill : Explain this screen », puis une explication de l'écran sans aucune action. Vérifié avec un modèle scénarisé ; avec un vrai modèle, c'est ce qui importe.
- Ne teste pas `/rename`, `/email` ou `/fillform` sur de vraies données avant d'avoir lu leurs instructions (Réglages → Skills) et gardé les confirmations.

### 8. Créer son propre skill

Réglages → **Skills** → « Nouvelle compétence ». Renseigne : **Nom** « Dire bonjour », **Description** « Dit bonjour pour tester les skills, sans rien toucher », **Déclencheurs** `dis bonjour` et `/bonjour`, **Autonomie** « Guider seulement », **Instructions** : « Réponds simplement : Skill de test actif. N'utilise aucun outil sauf done. » Clique sur « Enregistrer la compétence ».

- **Attendu** : le skill apparaît dans « Vos compétences » ; le fichier existe : `ls ~/.config/dev.opendive.app/skills/` (un dossier avec un `SKILL.md`) ; l'onglet « SKILL.md » reflète le formulaire (et inversement) ; dans le panneau, `/bonjour` ou « dis bonjour » active « Skill : Dire bonjour » et le modèle répond comme demandé.
- Essaie aussi « Dupliquer pour personnaliser » sur un skill intégré. L'import (dossier, `.zip`, URL https) existe mais ses dialogues natifs n'ont jamais été exercés : essaie-le si tu veux, et signale ce qui plante.

### 9. La voix en push-to-talk

Depuis le 17 décembre (soir), la voix est testée automatiquement **par le vrai chemin audio** (micro et haut-parleur virtuels PipeWire, voir « Relancer les tests automatiques ») ; ton vrai micro et tes vrais haut-parleurs restent à vérifier par toi.

**À refaire en tout premier : « Passer à la voix » (le bouton qui ne faisait rien)** — c'est maintenant un vrai mode conversation, sans casque :

1. Dans le panneau, clique sur le bouton **« Passer à la voix »** (icône d'ondes, en bas à droite). **Attendu, tout de suite** : la zone de saisie devient une bande « **J'écoute…** » avec des barres qui **bougent quand tu parles** ; le petit micro devient vert ; le bouton s'appelle maintenant « Passer à la saisie » (icône clavier). GNOME affiche son indicateur de micro.
2. Dis « Combien font douze plus trente ? » puis **tais-toi** : « Transcription… », ta phrase apparaît (avec l'icône micro), « Je m'en occupe… », puis « **Je réponds…** » et tu entends la réponse sur les haut-parleurs du portable. **Pendant la réponse, le micro est fermé** (l'assistant ne peut pas s'entendre lui-même). Environ 0,35 s après la fin de la réponse, « J'écoute… » revient **sans rien cliquer**.
3. Pose une deuxième question (« Quelle est la capitale de l'Italie ? ») : même boucle. Laisse ensuite le silence 30 s : rien ne doit se passer, aucun message « Je n'ai rien entendu ».
4. **Le petit micro dans ce mode** : un clic **coupe le micro** (« Micro coupé », icône barrée rouge, l'indicateur GNOME disparaît), un second clic le **réactive**. **Pendant que l'assistant parle**, un clic l'**interrompt** et il t'écoute aussitôt.
5. **Sortir** : le bouton « Passer à la saisie », ou **Échap**, ou masquer le panneau. Le micro est libéré tout de suite (l'indicateur GNOME s'éteint) et la lecture s'arrête.
6. Avec une tâche réelle (« ouvre la calculatrice ») : les étapes s'affichent comme d'habitude ; si l'agent pose une question, elle est **dite** et ta phrase suivante **y répond**. Si tu bouges la souris pendant une action (tâche en pause), il le dit ; « **reprends** » la relance.
7. Réglages → Voix → Déclenchement → « **Mains libres (mode vocal automatique)** » : le même mode démarre tout seul quand le panneau s'affiche. « Interrompre en parlant (casque uniquement) » est **désactivé** par défaut (ton ancien réglage, jamais choisi, a été converti) : ne l'active qu'avec un casque.
8. Si ça ne marche pas, envoie `~/opendive.log` : lignes `voice: conversation on (barge-in off: half-duplex)`, `state armed … meter since the last state: max …` (si le max reste à 0,0x pendant que tu parles, le micro n'envoie rien), `utterance vad: …`, `transcript received`, `state speaking`, `conversation off reason user`.

**Nouveau (18 déc.) : isolation de la voix et parole pendant une tâche** — à tester dans ta pièce bruyante :

1. Réglages → Voix → section **« Isolation de la voix »** : un curseur « Force du filtrage » à 5 crans (Aucune, Légère, Standard, **Stricte** = défaut, Maximale). Clique sur **« Tester »** et parle pendant 15 s, en faisant aussi du bruit (clavier, télé, quelqu’un qui parle) : les barres **en couleur** sont ce que l’application prend pour ta voix, les **grises** du bruit ; le pourcentage s’affiche sous la jauge. Déplace le curseur pendant le test : l’effet est immédiat (ligne `od-audio: voice isolation set to max` dans le journal).
2. **Nouveau (0.3.1) : conversation libre.** « Passer à la voix », puis demande une tâche longue (« ouvre Firefox et cherche la météo à Lyon »). **Pendant que l’agent travaille**, dis simplement une autre demande, **sans mot-clé** (« Non, cherche plutôt les horaires du musée »). **Attendu** : ta phrase apparaît comme ton message (icône micro), la bande affiche « **Entendu, je m’adapte** », l’agent change de cap, et son résumé final est **dit à voix haute**. La bande rappelle seulement « Parlez quand vous voulez » (plus de « dites « arrête » »). Le bruit, le clavier, la télé ou une autre personne plus loin ne doivent toujours **rien** déclencher (affiché discrètement : « Pas pris : voix lointaine » / « Pas pris : bruit »).
3. Toujours pendant la tâche, dis **« Arrête ! »** : la tâche s’arrête (« Arrêté à la voix »). Refais une tâche et dis **« Attends »** : elle se met en pause et l’assistant dit « En pause. Dites « reprends »… » ; **« Reprends »** la relance.
4. Si l’agent demande confirmation, **« oui »** / **« non »** répondent (la carte est annoncée à voix haute : « dites oui ou non ») ; s’il pose une question, ta phrase suivante y répond, et **la suite de la tâche est dite** (en 0.3.0, après une réponse à la voix, le résumé final restait muet).
5. **Les deux boutons de la bande vocale** (à droite) : le **micro** coupe / réactive le micro — la tâche continue, la bande affiche « Micro coupé » ; le raccourci vocal (ou la touche « appuyer pour parler ») le réactive aussi ; dire « **coupe le micro** » le coupe. Le **haut-parleur** coupe les réponses parlées : l’agent répond par écrit et tu continues à parler ; le couper pendant qu’il parle arrête la voix aussitôt. Les deux choix sont mémorisés (Réglages → Voix : « Réponses parlées en mode vocal », et l’option « Couper le micro pendant que l’agent travaille »). Tab / Maj+Tab les atteignent, avec leur nom lu par un lecteur d’écran.
6. Option « Pendant une tâche » (même section) : « Seulement les commandes » remet la règle de la 0.3.0 (seuls « arrête », « attends », « reprends », « oui », « non » agissent pendant une tâche).
7. **Ta voix ne doit plus être refusée** quand tu parles moins fort (c’était le cas six fois de suite le 18/12 à 22:10) : parle normalement, puis plus doucement, puis très court (« oui », « non », « vas-y »). L’application apprend l’étendue de ta voix ; une prise douce mais nette après un silence est acceptée et la bande dit « **Voix douce reconnue** » (ligne `notice adapted` dans le journal). Si une prise est encore refusée, la ligne `ignored far-voice: … far: voice X dBFS, Y dB under the user's typical Z dBFS (takes A…B, N), floor F dBFS` dit pourquoi : envoie-la.
8. Dans `~/opendive.log`, chaque énoncé est décrit sans le texte : `od-audio: utterance … (VAD, isolation strict) … near voice N ms at X dBFS over Y dBFS, snr Z dB, voice prob P`, puis `webview[panel/voice]: ignored <raison>: …` (raisons : `far-voice` avec `short` / `snr` / `quiet` / `far` / `unsure`, `noise-transcript`, `busy` (option « seulement les commandes »), `unclear`) ou `task command stop|pause|resume|confirm|deny|steer|mute`. La ligne `conversation on …` donne aussi `spoken answers on|off; during a task steer|commands`. À la fin de chaque écoute : `voice isolation cost … ms of CPU for … ms of audio (… % of one core)`.

**Ancien test (toujours valable) : le clic sur le micro (une phrase)** :

1. Réglages → **Voix** : la deuxième ligne est maintenant **« Langue parlée »**. Elle doit afficher « Langue du système (français) » (depuis la 0.4.2 ; « System language (French) » si l'interface est en anglais) : ton ancien réglage « Automatique » ou « Même langue que l'interface » (que tu n'avais jamais choisi) a été converti une fois pour toutes. « Détection automatique » reste disponible, mais avec un micro faible ou bruité Whisper se trompe de langue (c'est ce qui donnait du coréen).
2. Dans le panneau, **clique une fois** sur le micro, dis « Combien font douze plus trente ? », puis **attends** (l'écoute s'arrête seule quand tu te tais) ou **reclique**. **Attendu** : « À l'écoute… », « Transcription… », ta phrase **en français** dans la conversation, puis la réponse lue **sans hachures**.
3. Clique sur le micro et **ne dis rien** : après environ 8 s, le message « Je n'ai rien entendu… » doit apparaître, **sans** qu'une tâche démarre et sans rien envoyer à OpenAI.
4. Si le panneau affiche « Je vous entends à peine : le micro est très faible… », monte le volume d'entrée (Paramètres GNOME → Son → Entrée ; il était à 27 %).
5. **Mains libres** : c'est désormais le mode vocal ci-dessus, démarré tout seul (un clic sur le micro le **coupe**, il ne l'arrête plus).
5 bis. **Première prise après un moment sans micro** : ton micro de portable (ALC257) commence chaque prise « à froid » par jusqu'à 0,35 s de signal saturé puis un décalage qui s'éteint (mesuré 8 fois sur 10 ici). C'est ce qui faisait rejeter ta première prise. L'application le retire maintenant ; dans le journal, la ligne `capture stopped after …` se termine par `start-up transient: N ms at full scale, first M ms muted`. Fais une première prise après une minute de silence et vérifie qu'elle est bien transcrite.
6. En cas de problème, envoie `~/opendive.log` : chaque prise de son y est décrite (périphérique, canaux, fréquence, durée, niveau RMS/crête, gain appliqué, langue envoyée, modèle), jamais le texte.

Ce que tu dois lire dans `~/opendive.log` pour un tour de parole (exemple réel du banc de test) :
`od-audio: capturing from Default Audio Device @ 48000 Hz, 2 ch, F32 (device id alsa:default)`,
`utterance tap: 2600 ms @ 16000 Hz, rms -34.7 dBFS, peak -18.8 dBFS, voice -30.4 dBFS over noise -53.6 dBFS (940 ms active, 860 ms voiced), gain +10.4 dB, sent to STT whisper-1 language fr`,
`capture stopped after … ms`, puis à la fin de la réponse `output closed after 2000 ms idle`. Si la ligne `utterance` dit `NOT sent (no voice in it)` alors que tu as parlé, le micro choisi n'est pas le bon ou son volume est trop bas ; si `voice` est à peine au-dessus de `noise`, la pièce est trop bruyante pour ce micro.

Ancienne procédure (moteurs locaux, toujours valable) :

1. **Vérifie d'abord le niveau du micro** : Réglages → **Voix** → « Périphériques audio » → choisis ton « Microphone » → « Tester le microphone » → « Démarrer », parle et regarde « Niveau du microphone » bouger (s'arrête seul après 10 s). **Attention** : lors d'une sonde automatique, le niveau est apparu **anormalement élevé** (0,73 dans une pièce calme). Si la jauge est quasi pleine en silence, essaie un autre périphérique d'entrée (évite ceux nommés « Monitor… ») et note lequel. Si elle reste collée en haut, le micro ou son gain est en cause : signale-le avec le nom du périphérique.
2. **Modèles locaux** : même page, « Modèles sur l'appareil » → « Télécharger » **Whisper base** (reconnaissance, environ 160 Mo), **Supertonic 3** (synthèse, environ 130 Mo, français compris) et **Silero VAD** (détection de voix, moins de 1 Mo). Attends « Installé ». Dans Réglages → Modèles, laisse les rôles Reconnaissance et Synthèse **vides** pour utiliser ces moteurs. Règle « Langue » sur Français (ou Automatique).
3. « Tester la voix » → « Lire » : tu dois entendre « Bonjour, je suis votre assistant. » (Supertonic).
4. **Parle** : dans le panneau, **maintiens le bouton micro** (« Maintenir pour parler »), dis « Ouvre la calculatrice », relâche. **Attendu** : « À l'écoute… », « Transcription… », ta phrase apparaît dans la conversation avec la mention « Dit à voix haute », puis l'agent exécute la tâche et (réglage « Dire les réponses ») répond à voix haute.
5. **Pas besoin de casque** dans le mode par défaut : le micro est fermé pendant les réponses (« semi-duplex »). Il n'y a **pas d'annulation d'écho** : n'active « Interrompre en parlant » qu'avec un casque. Le raccourci `Ctrl+Maj+Espace` ne marchera pas sous Wayland (voir plus haut) : utilise le bouton micro.
6. Le mode **Mains libres** et « Passer à la voix » sont testés par le banc audio (deux demandes de suite, écho du haut-parleur renvoyé dans le micro) ; le **Mot d'activation** (« hey dive ») est testé au banc une fois (cas `wakeword`, voir PROGRESS) : il envoie à la reconnaissance vocale chaque bruit qui ressemble à une voix, donc il coûte des appels dans une pièce bruyante.
7. Le moteur **Temps réel** (parole à parole, ce qu'on appelle parfois « le mode live ») **n'est pas implémenté** : l'option est grisée, c'est normal, et Réglages → Modèles affiche à la place de « Voix temps réel » l'encadré « Pas encore disponible ». La conversation à voix haute, c'est « Passer à la voix » (ou « Mains libres »).
8. **Langue envoyée à la reconnaissance** : seule « Langue parlée » (Réglages → Voix) compte ; l'ancien champ de langue du rôle Reconnaissance a disparu (converti une fois). Dans `~/opendive.log`, la ligne `utterance … sent to STT whisper-1 language fr` doit dire `fr`.

En cas d'échec : pas de transcription → regarde le niveau du micro et le terminal ; texte incohérent → essaie Whisper `small` (plus lent) ou règle la langue ; silence de l'assistant → « Dire les réponses » est-il coché, et la sortie audio choisie est-elle la bonne ?

### 10. Fréquence de capture et mode vidéo

Réglages → **Capture d'écran**.

- **Captures** (recommandé) : stratégie « Adaptative » (nouvelle image si l'écran change, après chaque action, au moins toutes les 5 s ; intervalle minimum 500 ms), « Intervalle fixe » ou « À la demande ». Réduis « Largeur maximale » à 640 puis refais le scénario 1 : la ligne « Capture (…) » doit indiquer une image plus petite et plus légère. Sous Wayland, « Fenêtre active » est sans effet (écran entier toujours).
- **Mode vidéo** : choisis « Flux vidéo ». **Attendu** : l'**avertissement de coût** « Le flux vidéo coûte plus cher » avec une estimation de coût par heure pour ton modèle (ou « Tarif inconnu »), une case « Je comprends… » à cocher, et deux boutons « Garder les captures » / « Passer en vidéo ». Vérifie que « Garder les captures » laisse bien le mode Captures. **Ne lance pas de vraie tâche en vidéo avec un modèle payant** sans plafond de budget : ce mode n'a jamais été testé de bout en bout (seulement les réglages, l'avertissement et un flux d'images de base). Il revient aux captures tout seul après le délai d'inactivité (120 s par défaut).

### 11. Le panneau comme une vraie application (dock, Alt-Tab, réduire, premier plan)

À vérifier sur ton vrai bureau GNOME (c'est la seule chose que les tests automatiques ne peuvent pas voir : le vrai dock).

1. Lance avec `scripts/run-debug.sh` : il installe (si besoin) `~/.local/share/applications/opendive.desktop` et les icônes dans `~/.local/share/icons/hicolor/`, puis démarre l'application. **Attendu** : le panneau est visible, **une icône OpenDive (le « O » vert et noir avec la flèche) apparaît dans le dock** avec la mention « OpenDive » au survol, et dans la liste **Alt-Tab** avec le même nom et la même icône, **pas l'engrenage générique**. Si c'est l'engrenage : `xprop WM_CLASS` puis clic sur le panneau doit répondre `"opendive", "opendive"` ; sinon note ce que tu vois.
2. **Réduire** : bouton « Réduire dans la barre des tâches » de l'en-tête du panneau. Le panneau disparaît, l'icône reste dans le dock. Clique l'icône du dock : le panneau revient. Même chose avec Alt-Tab.
3. **Masquer** : bouton « Masquer dans la zone de notification » (ou `--hide`). Le panneau disparaît du dock aussi ; clique l'icône de l'application dans la grille des applications, ou lance `scripts/run-debug.sh --show` : il revient.
4. **Premier plan** : bouton « Garder au premier plan » (punaise) du panneau, ou Réglages → **Sécurité → Comportement → « Garder le panneau au premier plan »**, ou la case « Always on top » du menu de la zone de notification (les trois sont liés). Désactivé : ouvre une autre fenêtre par-dessus, le panneau passe dessous ; `scripts/run-debug.sh --toggle` le ramène devant (au lieu de le masquer). Réactivé : il repasse au-dessus de tout et suit les espaces de travail. Le choix est retenu au redémarrage.
5. **Dock et barre des tâches** : décoche « Afficher dans le dock et la barre des tâches » : le panneau n'est plus dans le dock ni dans Alt-Tab (« Réduire » le masque alors vers la zone de notification). Recoche pour revenir.
6. **Pendant une tâche** : lance une tâche, **réduis le panneau** pendant qu'elle tourne : elle doit continuer, et le panneau **ne doit pas se rouvrir tout seul** (même s'il gênait un clic). Une tâche lancée à la voix ou en ligne de commande panneau réduit doit aussi s'exécuter. `--toggle`, `--show` rouvrent le panneau réduit.
7. **Menu de la zone de notification** : « Show OpenDive » / « Hide », « Always on top » (case), Mode, Pause, Stop, Settings, Quit. Sous GNOME le clic sur l'icône ouvre toujours le menu (limite d'AppIndicator).
8. Clic droit sur l'icône du dock : « Show/Hide panel », « Settings », « Stop the agent » (les actions du lanceur). « Quitter » du dock ne ferme que le panneau (l'application reste dans la zone de notification).
9. Pour revenir à l'état initial : `scripts/run-debug.sh --uninstall-desktop`.

### 12. Nouvelle conversation

1. Fais une première demande (par exemple « Ouvre la calculatrice et calcule 7 fois 6 »), puis clique le bouton **Nouvelle conversation** (crayon, première icône de l'en-tête ; l'infobulle dit « Nouvelle conversation (Ctrl+N) »). **Attendu** : la conversation disparaît, l'écran d'accueil et ses suggestions reviennent, le curseur est dans le champ de saisie (tu peux taper sans cliquer), le compteur d'étapes repart de zéro. Un brouillon non envoyé reste dans le champ.
2. Envoie une seconde demande sur un autre sujet : le modèle ne doit pas parler de la première (il ne la reçoit plus). Ouvre Réglages → **Historique** : les deux conversations sont listées, chacune avec son titre, ses jetons et son coût.
3. **Ctrl+N** dans le panneau (même pendant la frappe) fait la même chose ; `opendive --new` (ou `scripts/run-debug.sh --new`) aussi, panneau masqué ou non.
4. **Pendant une tâche** (en cours, en pause, ou en attente d'une réponse ou d'une confirmation) : le panneau demande « Une tâche est en cours » avec **Arrêter et commencer** / **Annuler**. Rien n'est arrêté avant ta réponse ; Annuler (ou Échap) laisse tout comme avant ; la carte disparaît d'elle-même si la tâche se termine entre-temps. Une carte question ou confirmation en attente ne survit pas à « Arrêter et commencer ».
5. **Pendant la conversation vocale** (« Passer à la voix ») : le bouton est grisé, son infobulle l'explique ; Ctrl+N et `--new` affichent « Quittez d'abord la conversation vocale (Échap) » et ne font rien. Aucun test automatique ne couvre ce cas avec un vrai micro (seulement des tests unitaires).
6. Pas d'entrée dans le menu de la zone de notification pour l'instant (menu du lot GNOME).

### 13. Une recherche sur plusieurs pages (ta tâche du 18/12)

Dans Firefox, demande en mode Agir une recherche et la position d'un site dans les résultats (par exemple ta recherche du 18/12).

- **Attendu** : l'agent lit la page de résultats **en texte** (étape « Lecture de la page » / « Recherche de « … » dans la page ») au lieu de faire défiler des captures, suit le lien de la page suivante (« Ouverture de « Suivant » »), note ce qu'il a vérifié et répond avec la page, le rang et la position globale — ou dit qu'il ne l'a pas trouvé et ce qu'il a vérifié.
- L'en-tête du panneau affiche **« Étape N/50 · coût · durée »** pendant toute la tâche.
- S'il tourne en rond (les mêmes écrans reviennent, rien de nouveau à lire), il reçoit au bout de 6 étapes l'ordre de changer de méthode ; au bout de 12 il **s'arrête de lui-même** et te dit ce qu'il a trouvé et ce qui l'a bloqué (carte « Terminé » avec son compte rendu). Plus jamais deux minutes de boucle silencieuse.
- Si ça tourne mal quand même : envoie le fichier journal (voir « Remonter un problème ») : chaque étape y dit si l'écran a changé.
- Non vérifié sur ton bureau : Google refuse les requêtes du bac à sable (page « Je ne suis pas un robot » : l'agent te demande alors de la valider) ; seul le moteur local de test et la confirmation publique décrite dans `docs/PROGRESS.md` ont été joués.

### 14. La version, partout, et « OpenDive a été mis à jour »

1. **Panneau** : à droite du nom « OpenDive », une petite étiquette grise `v0.2.0` (suivie d'un badge `dev` orange sur un build de débogage, rien sur une version publiée). Elle est là panneau replié comme déplié. Survole-la : l'infobulle donne la ligne de build complète (version, canal, date, commit, système). Clique-la : les Réglages s'ouvrent sur **À propos**. Les six icônes de l'en-tête ne bougent pas.
2. **Réglages → À propos** : bloc « Version » (version, canal, date de build UTC, commit — « Aucun commit » tant que le dépôt n'en a pas —, plateforme, ligne de build), bloc « Informations système » (système, session de bureau, WebView, Tauri), **Copier les informations** (le bouton passe à « Copié » ; colle le texte dans un éditeur : 8 à 11 lignes, aucun nom d'utilisateur, le dossier personnel est remplacé par `~`), puis « Nouveautés de la version 0.2.0 » dans la langue de l'interface. Pied de la barre latérale : `v0.2.0` ; premier écran de l'assistant : la version sous le logo.
3. **Ligne de commande** : `opendive --version`, `opendive -V`, `opendive --help` (la ligne d'aide mentionne `--version`). Rien ne s'ouvre, même si une instance tourne.
4. **Zone de notification** : la première ligne du menu est « OpenDive 0.2.0 » (grisée, non traduite) ; l'infobulle de l'icône dit la même chose.
5. **Après une mise à jour** : au premier lancement d'une version différente de celle que le profil a enregistrée (`lastSeenVersion` dans `settings.json`), une bande verte discrète apparaît au-dessus du champ de saisie : « OpenDive a été mis à jour en 0.2.0 — Voir les nouveautés » (lien vers À propos). Elle ne revient plus une fois fermée, suivie, ou après avoir ouvert À propos. Pour la revoir : quitte l'application, mets `"lastSeenVersion": "0.1.0"` dans `settings.json`, relance. Un tout premier lancement (assistant pas terminé) n'affiche rien et enregistre la version.
6. **Publier** : voir `docs/RELEASING.md` (`scripts/version.sh bump minor`, journal des modifications, `scripts/bundle.sh`, tag `vX.Y.Z` à ta décision). Aucune vérification de mise à jour par le réseau n'existe encore.

## Limites connues

Les limites **Wayland (GNOME)** d'abord, car c'est ta machine :

- **Écran principal seulement** ; pas de multi-écran.
- **Pas de liste de fenêtres ni de fenêtre active** : les **listes d'applications autorisées/bloquées ne sont pas appliquées** (au mieux), et la capture est toujours **l'écran entier, panneau compris**.
- **GNOME affiche son indicateur « l'écran est partagé »** tant que l'agent travaille (la session de partage se ferme après 60 s d'inactivité, jamais exercé en réel).
- **Les raccourcis propres à OpenDive ne se déclenchent pas** au-dessus des applications Wayland natives : raccourcis personnalisés GNOME à la main, voir plus haut. Pas de bouton dans l'application pour le faire.
- **`Échap` `Échap` ne marche pas** pendant que l'agent agit ; **la frappe au clavier ne met pas en pause** l'agent (la souris, si).
- **Apps Wayland natives** : l'arbre d'accessibilité donne des coordonnées relatives à la fenêtre ; il sert de contexte, et le modèle clique d'après l'image. Moins précis que sur X11.
- Les caractères hors de ta disposition de clavier passent par le **presse-papiers** (écrasé), pas dans un terminal.
- Les **autres compositeurs Wayland** (KDE, Sway…) ne sont pas pris en charge ; un backend par le portail du bureau est prévu.

Autres limites :

- Le **temps réel parole à parole** n'est pas implémenté ; pas d'annulation d'écho ; pas de voix du système ; les modèles vocaux se téléchargent à la demande (rien n'est embarqué).
- Le **repli entre modèles** (Réglages → Modèles → « Ajouter un repli ») est branché depuis le 18 décembre : si le modèle principal échoue (panne, quota, erreur serveur), l'appel repart sur le suivant et le journal d'audit le note (`fallback`).
- Le **mode vidéo** n'est que partiel ; les **zones masquées**, le masquage des données personnelles, le client MCP, la mémoire à long terme, l'enregistrement par démonstration, le catalogue de skills, les skills planifiés, l'API locale, le multi-écran et les thèmes autres que clair/sombre **n'existent pas**.
- L'outil « shell » n'existe pas : l'interrupteur « Autoriser les commandes shell » est grisé et le dit.
- Pas de bouton « Nouvelle conversation » dans le panneau : la conversation grandit jusqu'au redémarrage. Pas de bouton « toujours autoriser » sur les cartes de confirmation.
- Le texte « obscurci » affiché pour le stockage des clés de repli est trompeur : le fichier est **en clair** avec droits 0600.
- L'export/import des réglages (dialogue natif) et « Ouvrir le dossier » des skills étaient cassés (permissions manquantes) ; corrigés et vérifiés en bac à sable X11 le 18 décembre. L'import de skills par dialogue n'a pas été exercé.
- Le menu de la zone de notification est en anglais (« Show OpenDive », « Pause », « Resume »…).
- Aucune release, aucun paquet npm, la CI n'a jamais tourné.

## Ce qui n'a jamais été testé

- **Un vrai fournisseur cloud** (aucune clé n'était disponible) : tout est vérifié contre un faux serveur compatible OpenAI. OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Groq, ElevenLabs, Deepgram… sont donc **à découvrir** par toi.
- **Un vrai microphone et de vrais haut-parleurs** (le banc PipeWire passe par le même code, mais pas par ta carte son ni par l'acoustique de ta pièce), et la phrase d'activation hors tests unitaires.
- **macOS et Windows** : testés uniquement sur les machines virtuelles d'intégration continue de GitHub (compilation, installation, autotest, tâche scriptée ; voir `docs/PORTING.md`), jamais sur un vrai PC ou Mac.
- Le **mode vidéo** de bout en bout, le **multi-écran**.
- Une session **entièrement hors ligne avec un vrai LLM local** de bout en bout.
- Le calque d'annotations et le curseur de l'agent sur **ton bureau Wayland réel**.

## Relancer les tests automatiques

Ils tournent dans des sessions privées sans écran : ils ne touchent pas à ton bureau (ni à ton clavier ni à ta souris). Prérequis : `source scripts/dev-env.sh` et le binaire de débogage à jour (commande de reconstruction plus haut). Les durées ci-dessous sont celles du dernier lancement observé ; les autres sont des ordres de grandeur non mesurés.

| Commande | Ce qu'elle fait | Durée |
|----------|-----------------|-------|
| `npm test` | Tests TypeScript : cœur (environ 450 tests), interface (environ 115), puis les tests de l'outil de version (`scripts/version.test.mjs`, 12 tests, aussi `npm run test:scripts` ou `scripts/version.sh selftest`) | quelques minutes (non mesuré) |
| `scripts/version.sh check` | Vérifie que `VERSION`, tous les manifestes (npm, Tauri, Cargo, `Cargo.lock`, `package-lock.json`), les deux journaux des modifications et les notes de version embarquées disent la même chose ; code de sortie 1 sinon. Aussi appelé par `scripts/bundle.sh` et par le workflow de publication | moins d'une seconde |
| `npm run typecheck` | Vérification des types | moins d'une minute (non mesuré) |
| `cargo test --workspace` | Tests Rust (environ 140) | plusieurs minutes si compilation à froid (non mesuré) |
| `scripts/e2e.sh` | 11 scénarios dans la vraie application, X11 sans écran, faux modèle (calculatrice, frappe, confirmation, stop et reprise, Ask, skill, premier lancement, voix, reprise après erreur, prise de main à la souris, parcours utilisateur complet). `scripts/e2e.sh 03 voice` n'en lance que certains | environ 12 minutes pour les 11 ; délai maximal de 300 s par scénario (900 s pour le parcours) |
| `scripts/e2e.sh 12` | **Prise de main à la souris** (faux modèle lent, interface en français, clics puis frappe) : (a) `TAKEOVER_RUNS` fois (4 par défaut), la main bouge ≈3 s à un moment tiré au hasard entre 0 et 8 s après Envoyer (avant, pendant les clics ou pendant la frappe) : la tâche doit finir **sans clic sur Reprendre** ; (b) un mouvement soutenu pendant ses clics le met en pause, carte « En pause » avec le compte à rebours « Reprise automatique dans N s », rien n'est cliqué tant que la main bouge, puis il **reprend tout seul** et finit ; (c) « Rester en pause » → toujours en pause 6 s plus tard, Reprendre → il continue, nouvelle pause → Stop depuis la carte, la carte le dit. Cibles trouvées dans l'arbre d'accessibilité | environ 3 minutes (délai max 900 s) |
| `scripts/wayland-e2e.sh search` | **Recherche sur plusieurs pages** dans un vrai Firefox (Wayland natif, profil jetable) d'un gnome-shell privé, en 1920×1080 si `OPENDIVE_WL_SANDBOX_SIZE=1920x1080` : moteur local hors ligne `e2e/fixtures/search-site/server.py` (10 résultats par page, 8 pages, lien « Next page », example-target.test en page 4 rang 3). Variantes `SEARCH_MODE=paginated|infinite|consent`, `SEARCH_ABSENT=1` (site absent : l'agent doit s'arrêter seul et dire qu'il ne l'a pas trouvé), `SEARCH_CHROME=1` (Chrome ouvert derrière, comme chez toi). `SEARCH_PROVIDER=mock` (défaut : faux modèle qui n'utilise que `read_page`/`activate_item`, donc prouve les outils natifs) ou `openai` (via le script qui fournit la clé, `SEARCH_MODEL`, `SEARCH_MAX_CALLS`). Vérifie la réponse (page, rang, position globale sans erreur de calcul), les pages réellement ouvertes (journal du site), compte appels et jetons ; `proxy/call-N.jpg` = ce que le modèle a vu à chaque appel. Les confirmations éventuelles sont acceptées sur la carte. `SEARCH_PUBLIC="requête|domaine"` : même chose sur le vrai moteur par défaut (requête générique uniquement) | 30 s à 2 min par variante |
| `scripts/e2e.sh 11` | **Parcours utilisateur complet**, profil vide, bureau en français, uniquement par clics et frappe : premier lancement **en anglais** (langue par défaut) → « Français » choisi dans la liste « Language · Langue » du premier écran de l'assistant (bascule immédiate du panneau et des Réglages, choix enregistré) → assistant en français (fournisseur, clé tapée dans l'interface, test, modèles, fin) → la fenêtre Réglages s'ouvre sans être cachée par le panneau et se ferme à la fin → tâche dans l'éditeur de texte avec accents pendant que la souris bouge après l'envoi (pas de pause, texte visible dans l'éditeur, carte « Terminé ») → message de suivi → question sans action → épingler/désépingler, réduire + `--toggle`, masquer + `--show`, replier/déplier, glisser au coin de l'écran → Réglages → Général : thème sombre et langue anglais/français, conservés après redémarrage. Faux modèle par défaut ; **avec la vraie API OpenAI** : `JOURNEY_PROVIDER=openai` à lancer via le script qui fournit la clé (relais local `e2e/real-model/openai-proxy.mjs` : l'application n'a qu'une fausse clé, `JOURNEY_MODEL=gpt-5.4-mini` ou `gpt-6.1-terra`) | 4 à 8 minutes ; délai maximal 900 s |
| `scripts/e2e.sh 14` | **Chaque contrôle du panneau**, cliqué comme un utilisateur (faux modèle, français) : suggestions, Agir/Guider/Demander (et les outils réellement proposés au modèle), Envoyer, Entrée, Maj+Entrée, historique ↑/↓, menu `/`, carte question (choix et réponse tapée), carte de confirmation (boutons), Pause/Reprendre/Stop, double Échap, `--stop`, carte d'erreur (Réessayer, Ouvrir les réglages), puce du modèle, détail d'une étape, bandeau « modèle inutilisable », Historique → « Charger plus », et **chaque outil de l'agent** une fois (capture, fenêtres, clic, double-clic, saisie, touches, presse-papiers, défilement, survol, glisser, attente, annotations, ouverture d'app) | environ 8 minutes |
| `scripts/e2e.sh 15` | **Menu de la zone de notification** cliqué par D-Bus comme le fait l'extension AppIndicator de GNOME (`e2e/lib/sni_watcher.py`), **en français** (profil où le français a été choisi) : Masquer/Afficher OpenDive, Toujours au premier plan, Mode (Agir/Guider/Demander), Réglages…, Pause → Reprendre → Arrêter pendant une tâche ; la langue passée en anglais dans les Réglages, le menu suit aussitôt (et revient en français) ; **tous les drapeaux** (`--hide`, `--show`, `--toggle`, `--settings page`, `--shortcut cycleMode/openSettings`) ; raccourcis globaux Ctrl+Espace et Ctrl+Maj+Échap tapés au clavier ; changement d'un raccourci dans Réglages → Raccourcis, nouvelle touche active, ancienne libérée, conservée après redémarrage | environ 1,5 minute |
| `scripts/e2e.sh 17` | **Réglages, contrôle par contrôle, en vérifiant l'effet annoncé** : mode par défaut, niveau de confirmation, types sensibles, applications bloquées, étapes max, plafond de budget, lancement à l'ouverture de session (dans un HOME jetable), format et largeur des captures (ce que reçoit le modèle), arbre d'accessibilité, mode vidéo, test du modèle, repli, fournisseur activé/renommé/testé/ajouté/supprimé, instructions (jusqu'au prompt), skills (créer, lancer, désactiver, dupliquer, supprimer, ouvrir le dossier), À propos (liens), export/import par le dialogue de fichiers, effacer l'historique, redémarrage, réinitialisation. Liens et dossiers passent par un faux `xdg-open` | environ 18 minutes |
| `scripts/e2e.sh 19` | **Nouvelle conversation**, cliquée et tapée comme un utilisateur (faux modèle, français) : bouton de l'en-tête (nom accessible, infobulle lue sur la capture), écran d'accueil de retour et composer actif sans clic, **ce que reçoit le modèle** (la seconde requête ne contient ni le message ni la réponse de la première, même nombre de messages qu'au départ), base d'historique (deux sessions, la première close, compteurs de jetons repartis de zéro) et Réglages → Historique, Ctrl+N depuis le champ de saisie (brouillon conservé), règle de la tâche en cours (carte « Arrêter et commencer » / « Annuler », Annuler et Échap n'arrêtent rien, la tâche continue, confirmer l'arrête et la ferme dans l'historique), carte question qui ne survit pas, `opendive --new` au repos et pendant une tâche | environ 3 minutes |
| `scripts/e2e-real-features.sh` (via le script qui fournit la clé, avec le verrou) | Les fonctions principales avec la **vraie API OpenAI** (`gpt-5.4-mini`, `REAL_MODEL` pour un autre) : Agir (saisie, calculatrice, retour à l'éditeur), Guider (annotations, aucun clic), Demander (réponse, aucune action), `/explain`, confirmation « Avant chaque action » → Autoriser, arrêt par le plafond de session, bouton « Corriger » du bandeau. Plafond d'appels par le relais (`REAL_MAX_CALLS`, 90) | 5 à 10 minutes |
| `scripts/wayland-e2e.sh controls` | Les contrôles principaux du panneau sous GNOME (vrai gnome-shell privé, clics par Mutter) : modes, carte question, Autoriser, Pause/Reprendre/Stop, Nouvelle conversation, puce du modèle | environ 2 minutes |
| `scripts/wayland-e2e.sh journey` | Le parcours dans un vrai gnome-shell privé, clics et frappe passant par Mutter comme une vraie souris : premier lancement en anglais sur un bureau français (le panneau demande de connecter un modèle, « Set up » ouvre les Réglages, « Français » choisi au premier écran, la suite en français), **assistant cliqué dans la fenêtre Réglages** (fournisseur, clé tapée dans le champ, test de connexion, modèles, autorisations, raccourcis, Terminer, « Ouvrir le panneau » ferme les Réglages), tâche dans une application Wayland native avec la souris qui bouge après l'envoi (pas de pause, phrase accentuée reçue), réduire + `--toggle`, masquer + `--show`, replier/déplier. Les boutons des Réglages sont trouvés par leur nom dans l'arbre d'accessibilité ; leur position à l'écran = coin visible du cadre Mutter (fenêtre du client de cadres, moins ses bords invisibles de 25 px) + coordonnées de l'arbre. Mêmes variables `JOURNEY_PROVIDER`/`JOURNEY_MODEL` (avec `JOURNEY_PROVIDER=openai` via le script qui fournit la clé : relais local, l'application n'a qu'une fausse clé tapée dans l'assistant) | environ 3 minutes |
| `scripts/wayland-e2e.sh windows` | Replier / déplier le panneau sous GNOME, au départ, après réduire + `--toggle`, après `--hide` + `--show` et après « Masquer dans la zone de notification » + `--show` ; hauteurs lues côté Mutter. `OPENDIVE_WL_SANDBOX_SIZE=1920x1080` pour un écran Full HD | environ 2 minutes |
| `scripts/wayland-e2e.sh settings` | La fenêtre Réglages ne s'ouvre jamais sous le panneau (barre de titre comprise) : ouverte par `opendive --settings voice`, par l'engrenage du panneau, par `opendive --settings` (même fonction que l'entrée « Settings… » de la zone de notification), après avoir déplacé le panneau, et avec le panneau replié. Soit elle est placée à côté du panneau (au besoin un peu plus petite), soit, s'il n'y a pas la place, elle reste devant lui jusqu'à sa fermeture ; toujours entièrement à l'écran | environ 3 minutes |
| `scripts/e2e.sh 20` | **Langue de l'interface sur un bureau français** (`LANG=fr_FR`) : un profil 0.4.1 resté sur l'ancien défaut « Système » passe en anglais (panneau et menu de la zone de notification) ; profil neuf : panneau, menu de la zone de notification et assistant en anglais, liste « Language · Langue » au premier écran, pied de la barre latérale « Language · Langue: English » ; Réglages → Général → « Français » : panneau, Réglages et menu basculent aussitôt, choix enregistré (`languageSet`), gardé après redémarrage ; retour à « English » de même ; « Suivre le système » choisi exprès : français, gardé après redémarrage (jamais converti) | environ 1 minute |
| `scripts/e2e.sh 21` | **Mise en page dans d'autres langues, avant toute traduction** : pseudo-langue `en-XA` (chaque texte ≈ 40 % plus long, accentué, entre ⟦ ⟧) puis `ar-XB` (anglais de droite à gauche) ; captures du panneau, de Réglages → Général avec la liste des langues ouverte (chaque langue dans son écriture : contrôle des polices), Voix, assistant ; réponse du modèle mêlant latin, cyrillique, chinois, japonais, coréen, arabe et devanagari | moins d'une minute |
| `scripts/e2e.sh 16` | Bureau en français : le modèle demande « Calculatrice » à `open_app` ; Ubuntu ne met que `Name=Calculator` dans le `.desktop` (la traduction est dans `gnome-calculator.mo`) : l'application doit s'ouvrir du premier coup, sans étape en échec | moins d'une minute |
| `scripts/wayland-e2e.sh task` (ou `stop`, `selftest`) | La vraie application dans un gnome-shell privé sans écran : requête tapée, clics et frappe accentuée dans une fenêtre Wayland native ; Stop ; autotest natif | environ 1 à 2 minutes par scénario (non mesuré précisément) |
| `scripts/audio-rig.sh selftest` | Vérifie le **banc audio** seul : crée un micro et un haut-parleur virtuels dans PipeWire (sans toucher aux périphériques par défaut, aux volumes ni à tes vrais haut-parleurs), y fait passer un WAV, compare les niveaux, supprime tout et vérifie avec `wpctl status` qu'il ne reste rien | quelques secondes |
| `scripts/e2e-voice-real.sh <cas>` (via le script qui fournit la clé OpenAI, avec le verrou des sandbox) | **La voix par le vrai chemin audio** (`e2e/scenarios/13-voice-real-audio.sh`) : l'application n'a ni `OPENDIVE_AUDIO_INPUT_WAV` ni `OPENDIVE_AUDIO_OUTPUT` ; elle capture par cpal → ALSA `default` → greffon PipeWire, pointé sur le micro virtuel par un `asoundrc` du profil isolé, et joue sur le haut-parleur virtuel, enregistré puis retranscrit. Vraie API OpenAI (STT `whisper-1` par défaut, TTS), agent factice ou réel (`E2E_AGENT=openai`). Cas : `normal` (clic micro, demande en français au niveau d'un micro de portable → transcription française sans coréen/CJK, réponse dite, retranscrite, sans trou), `quiet` (34 dB plus bas : gain automatique + avertissement « micro faible »), `room` (3 s du bruit mesuré chez toi, avec ses rafales, avant la demande), `silence` (bruit seul : « Je n'ai rien entendu », aucune requête STT, aucune tâche), `handsfree` (deux demandes de suite en mains libres), `mono44` (micro 44,1 kHz mono), `coldstart` (le transitoire de démarrage du micro du portable — 340 ms saturées puis décalage décroissant — juste avant la demande, second clic avant la fin de parole), `conversation` (« Passer à la voix » cliqué, écho du haut-parleur renvoyé dans le micro à -6 dB : micro ouvert aussitôt, deux tours sans clic, micro fermé pendant les réponses, aucun tour déclenché par l'écho, jauge qui bouge, couper/réactiver, sortie par le bouton, Échap et masquage avec micro libéré), `wakeword` (« Hey Dive. Combien font… » après 3 s de bruit), `settings` (Réglages → Voix : « Tester le microphone », « Tester la voix », déclenchement « Mains libres »), et depuis le 18/12 (isolation de la voix) `task-noise` (tâche de 30 s sous bruits, télé, « Stop » lointain, toux et phrase de l'utilisateur : la tâche va au bout), `task-stop` (« Arrête ! » l'arrête), `noisy-conv` / `noisy-tv` (conversation dans un brouhaha / avec une télé, `E2E_TV_DB`), `noise-60` (60 s de bruits seuls : aucun tour), `isolation-ui` (curseur et jauge de Réglages → Voix), et depuis la 0.3.1 `task-steer` (deuxième demande dite pendant une tâche de 30 s, sans mot-clé : prise en compte, la tâche change de cap, résumé final dit et retranscrit depuis le haut-parleur), `task-controls` (micro coupé pendant la tâche : rien de transcrit, la tâche va au bout ; réactivé par le raccourci ; bouton haut-parleur pendant une longue réponse : lecture arrêtée aussitôt), `human` (32 prises de la même voix de −15 à −32 dBFS, réponses courtes, phrases qui s’éteignent, réponses parlées coupées : aucune refusée, jamais de flux de sortie), `busy-drop` (phrase dite pendant que l’agent répond : c’est la demande suivante) ; enchaînement et résumé : `scripts/e2e-voice-isolation.sh x11|wayland "<cas…>"`. Mesures hors ligne (vraie chaîne native + Whisper) : `e2e/lib/isolation-bench.ts`. Variante **GNOME Wayland** : `scripts/e2e-voice-real-wayland.sh <cas>` (même scénario dans un GNOME Shell sans écran avec Xwayland, captures et clics par Mutter). Vérifie aussi que l'application n'est reliée qu'aux nœuds du banc et que la sortie est fermée au repos. **C'est le scénario qui prouve la voix** | 1 à 2 minutes par cas |
| `scripts/e2e-voice-openai.sh` | Variante **rapide** : la demande est injectée en WAV après le micro et la sortie est jetée. Prouve STT/TTS OpenAI et l'enchaînement, **pas** le micro ni la lecture | environ 1 minute |
| `scripts/selftest.sh` | Autotest du pont natif (toutes les commandes) et des drapeaux `--toggle`, `--show`… | environ 1 minute (non mesuré) |
| `scripts/bundle.sh` | Build release + `.deb` + AppImage | environ 8 minutes à froid |

Les résultats des scénarios sont dans `e2e/out/<scénario>/` (captures, `app.log`, `chat.jsonl` = ce que le modèle a reçu et répondu, `audit.txt` = ce que l'application a fait, `assertions.txt`). Pour Wayland : `e2e/out/wayland-<nom>/`, avec `model-N.jpg` = ce que le modèle a vu. Le code de sortie est non nul si un scénario échoue.

## Remonter un problème

Rassemble, pour chaque problème :

1. **Ce que tu as fait** : le mode, la phrase **exacte**, l'application cible, ce que tu attendais et ce qui s'est passé.
2. **Le fournisseur et le modèle** de chaque rôle (Réglages → Modèles) et la version (Réglages → À propos). Les réglages sans secret : `~/.local/share/dev.opendive.app/settings.json` (les clés n'y figurent jamais ; vérifie quand même avant de partager).
3. **Le fichier journal de l'application** : il est écrit **quel que soit le lancement** (dock, démarrage de session, terminal) dans `~/.local/share/dev.opendive.app/logs/opendive.log` (chemin exact affiché dans Réglages → À propos → « Fichier journal » ; renouvelé à 5 Mo, les 3 précédents gardés en `opendive.1.log` à `opendive.3.log`). Une ligne par étape de l'agent : `step N model=… ms=… in=… out=… images=…` (appel au modèle), `step N action=scroll app=firefox ok=true ms=… screen=new|seen-before|unchanged` (ce que l'action a fait à l'écran), `tool=read_page … chars=… items=…`, `stagnation nudge|stop …`, `settle waited=…`, `takeover …`, `task done|final-report|step-limit …`. Jamais le texte tapé ni le contenu de l'écran. `OPENDIVE_LOG=debug` ajoute le détail natif (arbre d'accessibilité, capture).
4. **Le journal d'audit** de la session : Réglages → Historique (clique sur la session pour filtrer), ou la base `~/.local/share/dev.opendive.app/history.sqlite3`.
5. **Une capture d'écran** (touche `Impr. écran`), avec le panneau visible si possible.
6. Pour un échec des tests automatiques : le dossier **`e2e/out/<scénario>/`** correspondant en entier.
7. Pour la voix : le périphérique d'entrée choisi, ce que la jauge de niveau indique, et la langue réglée.

Les remarques les plus précieuses : « avec tel vrai modèle, tel scénario échoue à telle étape », « le calque est invisible sous Wayland », « le niveau du micro est collé en haut ».
