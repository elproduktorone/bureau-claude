# Bureau Claude (elproduktor)

Un petit ordinateur Linux dans un conteneur, affiché dans le navigateur, avec l'appli
Claude officielle pour Linux (bêta). À côté, dans son propre conteneur : Free Claude Code,
le relais qui envoie Claude vers d'autres fournisseurs (NVIDIA, Gemini, Kilo, LLM7, OpenRouter...).

## Ce qu'il y a dedans
- Image de base : `linuxserver/webtop:ubuntu-xfce` (bureau XFCE, Chromium).
- Appli Claude : paquet `claude-desktop` du dépôt apt officiel d'Anthropic.
- Conteneur `fcc` (dossier `fcc/`) : Free Claude Code (paquet PyPI `free-claude-code`).
  Pas d'adresse publique. Les autres conteneurs du même réseau le joignent sur `fcc:8082`,
  avec un jeton d'accès (créé tout seul au premier démarrage, jamais affiché).
- Lien entre les deux : un petit volume partagé `fcc-lien`. Dans le bureau, Free Claude Code
  reste à la même adresse qu'avant (127.0.0.1:8090), page de réglages comprise (/admin).
  Le jeton est recopié tout seul dans l'appli Claude.

## Sécurité
- Mot de passe obligatoire (variable `PASSWORD`, saisie dans Coolify). Utilisateur : `elproduktor`.
- HTTPS par Coolify. Pas d'accès au socket Docker ni à Coolify.
- Mémoire limitée à 2 Go pour protéger les autres apps du VPS.
- Aucun secret dans ce dépôt. Les clés API se tapent dans la page de Free Claude Code
  et restent dans le volume `fcc-data` du VPS. Au premier démarrage, les anciens réglages
  de `/config/.fcc` sont repris automatiquement (l'ancien dossier n'est pas effacé).
- Ne pas utiliser « Integrations > Connect » dans Free Claude Code : le lien est déjà fait.

## Claude VPS : l'appli du téléphone (service `mobile`)
- Une appli (dossier `mobile/`) à installer sur l'écran d'accueil du téléphone. Elle pilote **Claude Code**
  sur le VPS, branché sur Free Claude Code (`fcc:8082`, même jeton que le bureau).
- Projets (un dossier chacun, dans le volume `projets`, visible aussi dans le bureau dans `Projets`),
  discussions gardées (volume `mobile-data`), fichiers.
- Photos et fichiers (📎) : rangés dans `fichiers-recus/` du projet. Une discussion avec photo passe par
  le modèle `MODELE_IMAGES` (par défaut Gemini), qui sait lire les images.
- Si un fournisseur est à sa limite (erreur 429), l'appli passe tout seule au suivant de la liste
  `MODELES_SECOURS` (dans Coolify, « fournisseur/modèle » séparés par des virgules) et reprend la discussion.
  Elle retient les limites jusqu'à leur heure de fin. Si tout est plein, elle dit à quelle heure ça revient.
  Pour ajouter un fournisseur : menu « ⋯ » > « Fournisseurs d'IA » > « Ajouter une clé » (ou le lien que Claude VPS
  propose dans la discussion). La clé est collée dans un formulaire protégé ; le serveur l'écrit directement dans
  Free Claude Code (socket d'administration, réservé à root) sans qu'elle passe par la discussion ni par le modèle.
  Le fournisseur entre ensuite tout seul dans la chaîne de secours.
- Aperçus protégés par le mot de passe : `apercu.<domaine>/p/<projet>/...` (pages du projet) et
  `dev.<domaine>` (app lancée par Claude avec `apercu-lancer "commande"`, port 3000).
- Claude peut prendre des captures au format téléphone (`capture <adresse>`, Chromium) et les montrer.
- Voix : dictée (🎤) et lecture des réponses (🔊), avec la voix du téléphone.
- « Mettre en ligne » (onglet En ligne) : l'appli fait le commit et l'envoi sur GitHub après confirmation.
  Il faut `GITHUB_TOKEN` dans Coolify (clé GitHub « fine-grained », droits Contents en écriture sur ses dépôts).
  Pour un projet relié à GitHub, le créer en copiant le dépôt (champ « copier un dépôt GitHub »).
- Mot de passe : le même que le bureau (`PASSWORD`), gardé 90 jours sur le téléphone. 5 erreurs = blocage 5 minutes.
- Garde-fous : le serveur garde les secrets ; Claude tourne sous un autre utilisateur (1001) et ne voit
  ni le mot de passe, ni la clé GitHub, ni les clés API. `git push` et `sudo` lui sont refusés.
- Mémoire limitée à 1 Go (Claude, aperçu et captures compris). Au plus 2 discussions en même temps.
- Domaines du service `mobile` dans Coolify (séparés par des virgules) :
  `https://claude.62-77-157-118.sslip.io:8080,https://apercu.62-77-157-118.sslip.io:8080,https://dev.62-77-157-118.sslip.io:8080`
- Mettre à jour Claude Code : changer `CLAUDE_CODE_VERSION` dans `mobile/Dockerfile`, puis Redeploy.

## Installation sur Coolify
1. New Resource > Public Repository > ce dépôt, build pack **Docker Compose**.
2. Domaine du service `bureau` : `https://bureau.62-77-157-118.sslip.io:3000`
3. Variable `PASSWORD` : un mot de passe long (16 caractères ou plus). Le noter avant !
4. Deploy, puis ouvrir le lien.

## Première utilisation
1. Ouvrir le lien, se connecter (elproduktor + mot de passe).
2. Dans la page Free Claude Code : Providers, coller ses clés API, puis Apply.
3. Integrations > Claude Code in App > Connect (une seule fois, sur une installation neuve),
   puis redémarrer l'app dans Coolify pour que le jeton soit recopié.

## Mettre à jour
Changer `FCC_VERSION` dans `fcc/Dockerfile` pour Free Claude Code, puis Redeploy.
Un Redeploy récupère aussi la dernière version de l'appli Claude.

### Claude VPS se met à jour lui-même
- Le projet « Claude VPS (moi) » contient une copie de son code (`server.js` et `public/`). Claude VPS sait que c'est lui.
- `mise-a-jour-moi` demande l'installation. Le gardien (`mobile/gardien/gardien.js`, hors de portée de Claude) attend la fin
  de la réponse, vérifie le code, garde la version d'avant dans `/data/app/sauvegarde`, redémarre l'appli et contrôle
  qu'elle répond et tient une minute. Sinon il remet la sauvegarde tout seul (les changements restent dans le projet).
- `revenir-version-precedente` remet la sauvegarde. Si l'appli plante 3 fois en 2 minutes, le gardien la remet aussi.
- Un Redeploy Coolify installe la version de GitHub ; si Claude VPS avait changé son code, ses changements sont gardés
  dans `/data/app/modifs-de-claude` pour être repris dans le dépôt.


### Claude VPS apprend et s'améliore
Les modèles n'apprennent pas tout seuls : c'est l'appli qui lui donne une mémoire, gardée dans `/data/claude` (volume `mobile-data`),
qui survit aux redémarrages et aux Redeploy.
- **Carnet** : `memoire/lecons.md` et `memoire/preferences.md`, recopiés par le serveur dans sa consigne à chaque discussion
  (même avec un modèle gratuit qui ne lit pas les fichiers). Il y écrit avec `retenir "…"` / `retenir --preference "…"`.
- **Écriture automatique** : un message qui ressemble à une correction (« non », « c'est faux », « je t'ai déjà dit », bouton 👎)
  lui demande de noter la leçon ; « retiens », « à l'avenir »… lui font noter une préférence. Les outils qui échouent sans
  leçon notée, et les mises à jour de lui-même annulées par le gardien, lui sont remontrés à la discussion suivante.
- **Compétences** : `nouvelle-competence <nom> "<quand>"` crée une recette dans `~/.claude/skills/` (lue nativement par Claude Code).
- **Apprendre avec un document** : `apprendre <fichier ou lien>` extrait le texte d'un PDF (même scanné : images des pages),
  Word, PowerPoint, OpenDocument, EPUB ou page web, pour qu'il en tire une compétence. Menu ⋯ de la discussion > « 📚 Lui apprendre… ».
- **Outils permanents** : `pip install` (environnement `~/outils/venv`), `npm install -g` (dans `~/outils`), extensions MCP
  (`claude mcp add -s user …`). Il demande l'accord avant d'installer depuis internet. `mes-outils` fait l'inventaire.
- **Ménage de la semaine** : le serveur lui fait regrouper le carnet (copie gardée dans `memoire/archives`, carnet remis si le
  résultat est vide ou cassé) et il peut proposer UNE amélioration, faite seulement si on répond « Oui, fais-le ».
- Écran « ⋯ > 🧠 Ce que Claude a appris » : tout voir, ajouter une préférence, effacer une leçon ou une compétence, lancer le ménage.
