# Journal des modifications

Toutes les modifications notables d'OpenDive sont notées ici, la plus récente en premier. Le format suit
[Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le projet utilise le
[versionnage sémantique](https://semver.org/lang/fr/) (voir `docs/RELEASING.md`).

Ajoutez les nouvelles entrées sous `[Unreleased]`, dans le bon groupe `###` (Ajouté, Modifié, Obsolète,
Supprimé, Corrigé, Sécurité), une puce par changement, écrite pour l'utilisateur. `scripts/version.sh bump`
transforme `[Unreleased]` en section datée de la nouvelle version. Ce fichier est la version française de
`CHANGELOG.md` (mêmes entrées) : l'application affiche ces notes dans Réglages > À propos.

## [Unreleased]

## [0.6.0] - 2026-12-20

### Ajouté

- Trois niveaux d'autonomie, un seul contrôle : **Supervisé** (demande avant chaque action qui modifie quelque chose ; regarder et lire ne demandent jamais), **Semi-pilote automatique** (par défaut : agit seul, ne demande qu'avant les actions sensibles) et **Pilote automatique complet** (ne demande jamais, fait tout ce que la tâche demande). Le niveau actuel est toujours visible dans le panneau, à côté de Agir / Guider / Demander, et se change là, dans Réglages → Sécurité (avec l'explication complète), dans l'assistant de configuration, depuis le menu de la zone de notification, à la voix (« mode supervisé », « pilote automatique », dans chaque langue de l'interface) et avec `opendive --autonomy supervised|semi|full`.
- Le pilote automatique complet s'active délibérément : un avertissement la première fois (ce qu'il peut faire, qu'une page ou un document peut essayer de manipuler l'agent, que vous restez responsable) avec une confirmation qui n'est jamais le bouton par défaut, et à la voix un « oui » prononcé. Vous choisissez sa durée (cette tâche seulement, cette conversation, jusqu'à ce que vous le coupiez) et une limite de temps facultative après laquelle il revient au semi-pilote automatique. Tant qu'il est actif, le panneau affiche un badge et un cadre orange, et le bord de l'écran devient orange avec un badge pendant que l'agent travaille. Stop, Échap Échap, dire « stop », reprendre la souris, les limites d'étapes et de budget et l'historique fonctionnent toujours. La liste de blocage reste active par défaut (gestionnaires de mots de passe hors de portée) sauf si vous la levez pour le pilote automatique complet ; un texte lu à l'écran n'est jamais pris pour une instruction, à tous les niveaux ; par défaut l'agent décide lui-même quand un choix raisonnable existe au lieu de demander.
- Les cartes d'autorisation se répondent en un clic : Autoriser, Autoriser pour cette tâche, Toujours autoriser ce type (à revoir et retirer dans Réglages → Sécurité ; jamais proposé pour les paiements et les mots de passe) ou Refuser. En mode conversation vocale, la carte est dite brièvement et « oui », « oui pour toute la tâche » ou « non » y répond.
- Le niveau auquel une tâche s'est exécutée est indiqué sur sa carte de fin, noté dans l'historique avec chaque tâche, et inclus dans « Copier les informations » de Réglages → À propos.
- Conversation vocale : une demande dite en deux temps (« Lance Firefox et… », pause, « fais la recherche sur… ») part désormais en une seule demande. Un énoncé qui finit sur une conjonction, une hésitation ou « … » attend jusqu'à 1,5 s sa suite ; une phrase complète n'est jamais retardée.
- Installation en une ligne sous Linux, sans sudo ni outils de compilation : `curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh`. Le script télécharge l'AppImage de la dernière version, la vérifie avec `SHA256SUMS.txt`, l'installe dans votre dossier personnel avec une commande `opendive`, une entrée de menu et l'icône, et indique exactement quel paquet installer s'il manque une bibliothèque système. Relancez-le pour mettre à jour ; `--uninstall` désinstalle (et demande avant d'effacer vos réglages) ; `--deb` installe plutôt le `.deb` pour tout le système.
- Les versions publiées comprennent maintenant un `.rpm` pour Fedora et openSUSE (construit, pas encore testé).
- Assistant de configuration : dès que le test de connexion réussit et qu'aucune autorisation ne manque, un bouton **Terminer** clôt la configuration ; modèles, autorisations et raccourcis gardent leurs réglages par défaut et restent modifiables dans les Réglages.

### Modifié

- Ce qui demande votre accord en semi-pilote automatique est décidé par les règles d'OpenDive, pas seulement par ce que le modèle déclare : supprimer ou écraser, envoyer, publier, payer, mots de passe, installer, réglages du système ou de sécurité, et commandes qui modifient quelque chose. Une commande tapée dans un terminal est jugée une seule fois, en entier, au moment où elle s'exécute : taper `ls ~` puis Entrée ne demande plus deux fois ; les commandes en lecture seule (`ls`, `pwd`, `cat`, `git status`…) ne demandent jamais, tandis que `rm -rf`, `curl … | sh`, `sudo`, `git push --force`, `dd` ou un `>` qui écrase un fichier demandent une fois, avec la commande entière sur la carte.
- Les réglages existants gardent le comportement d'aujourd'hui : « seulement pour les actions sensibles » devient le semi-pilote automatique, « avant chaque action » le mode supervisé, « jamais » le pilote automatique complet jusqu'à ce que vous le coupiez. Le champ `autonomy:` d'un skill peut baisser le niveau, jamais le monter au-dessus du vôtre sauf si vous l'autorisez dans Réglages → Sécurité.
- L'avertissement « Blocked apps cannot be verified on this session… » n'apparaît plus à chaque tâche : il est noté une fois dans l'historique, et Réglages → Sécurité l'explique là où se règle la liste de blocage.
- Les installeurs Linux sont construits sur Ubuntu 24.04 : il faut la glibc 2.39 ou plus récente (Ubuntu 24.04+, Debian 13+, Fedora 40+, Arch et openSUSE Tumbleweed à jour). Sur un système plus ancien, compilez depuis les sources.
- Les raccourcis personnalisés GNOME créés par OpenDive appellent la commande `opendive` installée par l'installeur : ils continuent de fonctionner quand l'application tourne sans FUSE.

## [0.5.0] - 2026-12-19

### Ajouté

- Réglages → Général, une nouvelle première page : la langue de l'interface (« Language · Langue », chaque langue écrite dans sa propre langue) et le thème. La liste des langues est aussi sur le premier écran de l'assistant de configuration, et la barre latérale indique la langue actuelle. Le changement s'applique aussitôt au panneau, aux Réglages, au calque à l'écran et au menu de la zone de notification, sans redémarrage.
- Dix langues d'interface de plus : espagnol, portugais (Brésil), allemand, italien, chinois (simplifié), japonais, coréen, hindi, russe et arabe (de droite à gauche). Ce sont des traductions automatiques, pas encore relues par des locuteurs natifs : signalez un mot faux ou bizarre (README). Les commandes vocales (stop, attends, reprends, oui, non, coupe le micro) sont comprises dans chacune, vérifiées avec de vrais moteurs de reconnaissance vocale. Ajouter ou corriger une langue ne demande que des fichiers de données (docs/TRANSLATING.md). Les notes « Nouveautés » restent en anglais pour les langues autres que l'anglais et le français.

### Modifié

- Les nombres, montants, pourcentages, tailles, durées et dates suivent la langue de l'interface (virgule décimale, symbole monétaire là où la langue le place, chiffres latins partout).
- La ligne d'état du panneau montre toujours l'état en entier (« Réponse attendue ») ; quand la place manque, la ligne étape / coût / temps s'efface d'abord (le temps, puis le coût, puis « 3/50 »), la ligne complète restant dans une infobulle.
- Commandes vocales : les mots de politesse fonctionnent collés à la commande en chinois, japonais et coréen (« 请停止 », « 止めてください »), les graphies que les moteurs confondent sont acceptées (arabe ة/ه, hindi बन्द/बंद, caractères chinois traditionnels), et une phrase qui se termine seulement par un mot de commande n'est plus prise pour du bruit dans d'autres écritures.
- Les messages sont des phrases entières dans toutes les langues (plus de morceaux collés, comme « la reconnaissance vocale et la synthèse vocale », ni de nom de rôle glissé dans une phrase).
- L'interface est désormais en anglais par défaut, quelle que soit la langue du système. Si vous n'aviez jamais choisi de langue (l'ancien défaut suivait le système), OpenDive s'ouvre en anglais après cette mise à jour : choisissez la vôtre dans Réglages → Général. Une langue que vous aviez choisie est conservée, et « Suivre le système » reste proposé.
- La langue parlée suit désormais par défaut celle de votre bureau (« Langue du système » dans Réglages → Voix), indépendamment de la langue de l'interface : avec une interface en anglais, un francophone est toujours transcrit en français. Une langue parlée que vous aviez choisie est conservée.
- « Rétablir les valeurs par défaut » garde la langue de l'interface.

### Corrigé

- Français : les nombres en millions prennent la bonne forme du pluriel (« 1 000 000 de modèles »).
- Voix : le texte de la bande vocale (« Micro fermé · touchez-le pour m'interrompre ») n'est plus coupé ; il passe sur deux lignes si besoin.
- Voix : un « non, ne fais pas ça » dit sur une carte d'accord (« не надо », « 不用了 ») refuse l'action au lieu d'arrêter toute la tâche.

## [0.4.1] - 2026-12-19

### Ajouté

- Windows et macOS : première validation. Chaque modification peut désormais être compilée, installée (`.exe` NSIS et MSI sous Windows, `.dmg` sous macOS) et testée sur les machines virtuelles Windows, macOS Apple silicon et macOS Intel de GitHub : autotest natif, et une tâche scriptée qui clique et tape dans une autre fenêtre. Les deux restent expérimentales et non signées : personne ne les a encore utilisées sur un vrai PC ou Mac (docs/PORTING.md).

### Modifié

- Les raccourcis par défaut dépendent maintenant du système. Windows : l'arrêt est `Ctrl+Alt+Échap`, car Windows réserve `Ctrl+Maj+Échap` au Gestionnaire des tâches et l'ancien raccourci ne pouvait jamais être enregistré. macOS : le panneau s'affiche ou se masque avec `Option+Espace`, car `Contrôle+Espace` change la source de saisie. Linux garde ses raccourcis, et un raccourci que vous avez enregistré n'est jamais modifié.

### Corrigé

- Linux (X11, XWayland) : l'application pouvait se figer définitivement quand un raccourci global était appuyé ou relâché au moment où les raccourcis étaient réenregistrés (par exemple à l'enregistrement des réglages de raccourcis).
- Windows : l'application se fermait aussitôt au démarrage (« state() called before manage() »).
- macOS : le système pouvait fermer l'application à sa première utilisation du micro (texte d'explication manquant) ; macOS demande maintenant l'autorisation avec l'explication d'OpenDive.

## [0.4.0] - 2026-12-19

### Ajouté

- Mode vocal : deux boutons dans la bande vocale, tous deux mémorisés — le micro (couper / réactiver ; couper le micro n’arrête ni ne met en pause la tâche en cours, la bande affiche « Micro coupé » ; le raccourci vocal ou la touche « appuyer pour parler » le réactive aussi ; dire « coupe le micro » le coupe) et un haut-parleur (réponses parlées ou non : désactivées, l’agent répond par écrit et vous continuez à parler ; les couper pendant qu’il parle arrête la voix aussitôt). Réglages → Voix : « Réponses parlées en mode vocal » et « Couper le micro pendant que l’agent travaille ».

### Modifié

- Le mode vocal est une conversation libre : parlez quand vous voulez. Une phrase dite pendant que l’agent travaille est donnée à la tâche comme nouvelle consigne (comme un message écrit), affichée comme votre message et confirmée dans la bande (« Entendu, je m’adapte ») ; « arrête », « attends », « reprends », « oui », « non » restent des commandes. Plus besoin de dire quoi que ce soit avant, et l’indication « dites « arrête » » a disparu. L’ancienne règle (seulement les commandes pendant une tâche) reste dans Réglages → Voix → « Pendant une tâche » → « Seulement les commandes » ; un réglage 0.3.0 jamais choisi passe au nouveau défaut.
- Isolation de la voix, la décision « voix proche » : votre voix est maintenant jugée par rapport à votre propre niveau habituel et à son étendue, apprise sur vos tours de parole (une même personne devant son portable varie de 15 dB et plus d’une prise à l’autre), avec la probabilité de voix, le niveau au-dessus de la pièce, la durée et la présence d’une autre voix juste avant. Une prise douce mais nette après un silence est prise pour vous et l’application s’y adapte seule (la bande affiche « Voix douce reconnue ») ; les réponses courtes comme « oui », « non », « stop », « vas-y » passent. Le bruit, le clavier, la musique, une télé ou des personnes qui parlent sans arrêt restent ignorés. Chaque cran du curseur est décrit dans Réglages → Voix.

### Corrigé

- Mode vocal : après une question à laquelle vous aviez répondu à la voix, la suite de la tâche — son résumé final compris — s’affichait sans être dite. Chaque tour est maintenant répondu à voix haute : résumés, réponses, questions, une tâche finie sans un mot (« C’est fait. »), erreurs et cartes de confirmation (« dites oui ou non »).
- Mode vocal : votre propre voix était refusée encore et encore comme « voix lointaine » dès que vous parliez un peu moins fort que votre prise la plus forte, et les réponses courtes étaient refusées comme trop brèves.
- Mode vocal : une phrase entendue pendant que l’agent répondait, et transcrite une fois qu’il avait fini, était jetée (« ignored busy ») ; c’est maintenant la demande suivante.
- Cliquer pour parler : un clic sur le micro ou `opendive --shortcut voiceToggle` juste au démarrage de l’application pouvait arrêter l’écoute tout seul au bout de ~0,2 s (« Rien n’a été enregistré ») : le raccourci arrivé tôt était livré deux fois (début, puis fin), et un clic pendant le démarrage de la voix pouvait être ignoré. Chaque raccourci arrivé tôt est désormais livré une seule fois, et un clic pendant le démarrage est traité dès que la voix est prête.

- Taper juste après avoir cliqué un bouton du panneau (Afficher / Masquer la conversation, Nouvelle conversation, Réglages…) ou juste après avoir fermé les Réglages ne servait à rien : les touches allaient au bouton. Elles vont maintenant dans le champ de message.
- Les touches tapées au moment où le panneau apparaît au démarrage étaient perdues : le panneau apparaît désormais quand il peut les recevoir, et ce qui est tapé pendant la fin de son chargement arrive dans le champ de message.
- Cliquer l'en-tête du panneau puis appuyer deux fois sur Échap n'arrêtait pas la tâche : le clic mettait le gestionnaire de fenêtres en mode « déplacer la fenêtre », qui avalait le premier Échap. Le panneau ne se déplace plus que si l'on fait vraiment glisser son en-tête. Et pendant une tâche, un clic sur le panneau retient un instant la prochaine action de l'agent : son clic suivant dans l'autre application ne vous reprend plus le clavier sous les doigts.
- GNOME : après `--show`, la zone de notification ou `--toggle`, le panneau demande le clavier dès qu'il est à l'écran, et non 250 ms plus tard : les premières touches tapées ne partent plus dans la fenêtre précédente.
- Un clic dans le champ de message lui donne toujours le clavier, même quand le gestionnaire de fenêtres n'a pas activé le panneau pour ce clic (GNOME), et le champ n'a plus l'air actif quand une autre application a le clavier.
- `read_page` / `activate_item` marchent dans Chrome et les autres navigateurs basés sur Chromium, sans aucune option du navigateur : sous GNOME Wayland une fenêtre Chrome native n'était jamais reconnue comme fenêtre active (Chromium ne le signale pas), le lien « page suivante » d'une liste de résultats pouvait manquer dans le texte de la page, et la première lecture dans Brave pouvait ne trouver aucune page pendant que le navigateur construisait encore son arbre d'accessibilité (elle attend maintenant jusqu'à 3 s). Quand une application n'expose pas le texte de sa page, l'agent est clairement invité à lire la capture, et relire une telle fenêtre ne compte plus comme un progrès.
- GNOME Wayland : quand plusieurs applications se disent fenêtre active, les actions de l'agent ne sont plus étiquetées avec la mauvaise application (une action avait été étiquetée `chrome` alors que Firefox avait le focus) : l'application reste inconnue.
- Juste après que vous avez pris la souris, mis en pause, repris ou écrit dans le panneau, l'agent pouvait perdre la liste des éléments de l'application dans laquelle il travaille (le focus était sur le panneau d'OpenDive ou nulle part) et, avec une erreur du fournisseur à ce moment-là, la carte de pause était remplacée par une erreur. L'agent continue maintenant de lire cette fenêtre, signalée « sans le focus », et un appel au modèle qui échoue pendant la pause laisse la tâche en pause : l'étape est refaite après « Reprendre ».
- Linux : OpenDive active l'indicateur d'accessibilité du bureau (comme un lecteur d'écran) et le désactive désormais quand il quitte — aussi après un `kill`, et après un plantage au quitter suivant — si c'est lui qui l'avait activé et qu'aucun lecteur d'écran ne tourne.

## [0.3.0] - 2026-12-18

### Ajouté

- L'agent sait lire tout le texte d'une page web ou d'un document (`read_page`, avec recherche d'un mot ou d'un site), suivre un lien ou appuyer sur un bouton par son numéro (`activate_item`), ouvrir une adresse (`open_url`) et garder des notes d'une page à l'autre (`note`). Une recherche sur plusieurs pages ne dépend plus du défilement de captures (Linux ; pas encore macOS ni Windows).
- Contrôle de progression : après une action qui n'a rien changé, l'agent en est averti ; si les mêmes écrans reviennent sans rien de nouveau pendant 6 étapes, il doit changer de méthode, et au bout de 12 il s'arrête de lui-même en disant ce qu'il a trouvé et ce qui l'a bloqué. La limite d'étapes se termine par le même compte rendu.
- L'en-tête du panneau affiche « Étape N/max · coût · durée » pendant une tâche.
- Un fichier journal est toujours écrit (`opendive.log` dans le dossier de journaux de l'application, 3 fichiers de 5 Mo), avec une ligne par étape de l'agent (action, application, écran changé ou non, durée), jamais ce que vous tapez ni ce que l'écran affiche. Son chemin est dans Réglages → À propos.
- Après une pause parce que vous avez pris la souris, l'agent reprend tout seul quand vous l'avez lâchée depuis 3 secondes (compte à rebours et « Rester en pause » dans la carte ; Réglages → Sécurité → « Reprendre tout seul quand j'arrête »).
- Isolation de la voix, activée par défaut : réduction de bruit sur l'appareil (RNNoise) et filtre de voix proche ; clavier, musique, télé ou personnes plus loin que vous ne déclenchent rien. Réglages → Voix → « Isolation de la voix » : cinq crans d'Aucune à Maximale (Stricte par défaut), appliqués à chaud, avec une jauge « Tester » qui montre en couleur ce qui est pris pour votre voix et en gris ce qui est pris pour du bruit ; la bande vocale du panneau montre la même chose.
- Mode vocal pendant une tâche : seuls « arrête » / « stop » / « annule », « attends » / « pause », « reprends » / « continue » et oui / non sur une confirmation agissent ; le reste est affiché comme ignoré. Changer la tâche par une phrase est une option (Réglages → Voix → « Pendant une tâche »).

### Corrigé

- Une tâche sur une page web pouvait tourner en rond pendant des minutes (défiler, revenir en haut, chercher, défiler…) sans jamais atteindre la page suivante ni conclure.
- Le moindre mouvement de souris pouvait mettre une tâche en pause : l'agent attend désormais qu'une main en mouvement s'arrête avant d'agir, ignore les petits gestes, et refait une fois un clic quand son pointeur a été bousculé.
- Une infobulle restée ouverte au-dessus du champ de message en absorbait le clic : la demande tapée ensuite partait dans le vide.
- GNOME Wayland : le panneau pouvait rester incapable de prendre le clavier après une tâche quand deux demandes de focus se croisaient.
- Mode vocal : un « arrête » dit à voix haute ne pouvait pas arrêter une tâche lancée à la voix (tout ce qui était dit pendant la tâche attendait sa fin, puis devenait une nouvelle demande), et un bruit entendu pendant une tâche pouvait en changer le cours. Les transcriptions-bruit en lettres épelées (« L.O.U.T.E.S. ») ne deviennent plus des demandes.
- La capture du micro coûte beaucoup moins de processeur (environ 1 à 2 % d'un cœur avec l'isolation de la voix, contre environ 9 % avant dans les builds de développement).

## [0.2.0] - 2026-12-18

### Ajouté

- Versionnage : la version est toujours visible. Une petite étiquette `v0.2.0` est à côté du nom OpenDive dans le panneau (avec un badge `dev` sur les versions de développement) et ouvre Réglages > À propos ; le bas de la barre latérale, le premier écran de l'assistant et le menu de la zone de notification l'affichent aussi. `opendive --version` affiche la ligne de build complète.
- Réglages > À propos a un vrai bloc de version (canal, date de build, commit, plateforme, session de bureau, versions de WebKit et de Tauri, fichier journal), un bouton « Copier les informations » qui met un rapport propre dans le presse-papiers pour les signalements de bogue, et les nouveautés de la version en cours.
- Après une mise à jour, le panneau l'indique une fois : « OpenDive a été mis à jour en 0.2.0 », avec un lien vers les nouveautés.
- Mode conversation : « Passer à la voix » ouvre aussitôt le micro et dialogue sans les mains (écoute, transcription, agent, réponse dite, réécoute). Semi-duplex par défaut pour que l'écho des haut-parleurs ne soit pas pris pour une demande.
- Nouvelle conversation : un bouton (première icône de l'en-tête du panneau), Ctrl+N et `opendive --new` repartent d'un contexte propre. Une tâche en cours n'est arrêtée qu'après votre confirmation.
- Le panneau apparaît dans le dock, la barre des tâches et Alt-Tab, peut être réduit, et a une option « Toujours au premier plan » (panneau, menu de la zone de notification et Réglages > Sécurité). Le logo OpenDive est utilisé partout, et les actions du lanceur du dock sont en français.
- Listes de modèles par rôle avec test de connexion, avertissement quand un modèle vocal temps réel est choisi comme orchestrateur, et modèles de repli enfin réellement utilisés.
- Les applications se trouvent par leur nom français sur un bureau français (Calculatrice, Paramètres, Fichiers), y compris les traductions qu'Ubuntu garde dans des catalogues gettext.
- Le menu de la zone de notification suit la langue de l'interface et change à chaud quand elle change dans les Réglages.
- Un skill peut déclarer un `hotkey:` désormais enregistré, et choisir son propre modèle rapide.

### Modifié

- La prise de contrôle à la souris ne met l'agent en pause que pendant une action qui utilise la souris, plus pendant que le modèle réfléchit. La frappe le met en pause pendant les actions de saisie.
- La langue de la parole vient d'un seul réglage (Réglages > Voix). L'ancien indice de langue du modèle de transcription est migré une fois puis supprimé.
- La fenêtre Réglages s'ouvre à côté du panneau (ou devant lui s'il n'y a pas de place) au lieu d'en dessous.
- L'ombre du panneau tient dans sa fenêtre : plus de rectangle clair autour sur un fond blanc.
- « Mode par défaut » s'applique tout de suite, pas seulement après un redémarrage. « Autoriser les commandes shell » et « Set-of-marks sans arbre d'accessibilité » sont grisés avec la raison, puisqu'ils ne peuvent pas fonctionner.
- Traitement de la parole avant la transcription : pas de voix dans l'enregistrement, pas de demande ; les voix très faibles sont amplifiées ; les transcriptions de bruit (« Merci d'avoir regardé ») sont écartées.

### Corrigé

- La chaîne vocale ne faisait rien de visible sur certains micros : le bruit était découpé en énoncés envoyés comme demandes, et la première prise pouvait être saturée par le réveil du codec.
- « Masquer la conversation » ne faisait rien sous GNOME, et le panneau pouvait rester visible mais ignorer les clics après avoir été masqué puis réaffiché.
- L'agent se mettait en pause environ 0,8 s après chaque message à cause de la surveillance de la souris.
- Un modèle qui répondait en JSON brut (`{"question": ...}`) terminait la tâche sans rien faire. C'est maintenant transformé en vraie question.
- Réglages > Historique « Charger plus » ne chargeait rien, et l'export ou l'import des réglages échouait en silence.
- « Réessayer » renvoyait la réponse à une question au lieu de la tâche, et le compteur d'étapes additionnait les étapes des tâches arrêtées.
- Menu de la zone de notification : Reprendre et Arrêter étaient grisés justement pendant la pause.
- Plusieurs messages anglais dans l'interface française (garde-fou de boucle, capture d'écran, plafond de budget, « I stopped after N steps »), et « 1 étapes ».
- L'assistant n'accepte plus l'absence de clé API sous prétexte que l'adresse de base a été changée pour une adresse distante.

## [0.1.0] - 2026-12-17

### Ajouté

- Première version : un panneau flottant pour écrire ou dire une demande, un agent qui voit l'écran et agit avec la souris et le clavier, une surcouche avec curseur fantôme, et trois modes : Agir, Guider (annote, n'agit jamais) et Demander (répond, n'agit jamais).
- N'importe quel fournisseur de modèles pour chaque rôle (orchestrateur, vision, rapide, reconnaissance vocale, synthèse vocale), dans le cloud ou en local, avec les clés API dans le trousseau du système.
- Sécurité : confirmation des actions sensibles, listes d'applications autorisées et refusées, limite d'étapes, plafonds de budget, arrêt à tout moment, et pause automatique quand vous reprenez la souris ou le clavier.
- Skills (dossiers `SKILL.md`) avec commandes `/` et raccourcis, historique avec journal d'audit, entrée vocale et réponses dites, menu de la zone de notification, options de ligne de commande (`--toggle`, `--show`, `--settings`, `--stop`) et assistant de premier démarrage.
- Interface en anglais et en français, thèmes clair et sombre, aucune télémétrie.
- Paquets Linux : `.deb` et AppImage.

[Unreleased]: https://github.com/georgesmomo/opendive/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/georgesmomo/opendive/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/georgesmomo/opendive/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/georgesmomo/opendive/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/georgesmomo/opendive/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/georgesmomo/opendive/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/georgesmomo/opendive/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/georgesmomo/opendive/releases/tag/v0.1.0
