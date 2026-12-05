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
