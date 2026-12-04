# Bureau Claude (elproduktor)

Un petit ordinateur Linux dans un conteneur, affiché dans le navigateur.
Dessus : l'appli Claude officielle pour Linux (bêta) et Free Claude Code,
le relais qui envoie Claude vers d'autres fournisseurs (NVIDIA, Groq, Gemini...).

## Ce qu'il y a dedans
- Image de base : `linuxserver/webtop:ubuntu-xfce` (bureau XFCE, Chromium).
- Appli Claude : paquet `claude-desktop` du dépôt apt officiel d'Anthropic.
- Free Claude Code : paquet PyPI `free-claude-code`. Il tourne en continu, seulement
  à l'intérieur du conteneur (127.0.0.1:8090). Sa page de réglages s'ouvre toute seule.

## Sécurité
- Mot de passe obligatoire (variable `PASSWORD`, saisie dans Coolify). Utilisateur : `elproduktor`.
- HTTPS par Coolify. Pas d'accès au socket Docker ni à Coolify.
- Mémoire limitée à 2 Go pour protéger les autres apps du VPS.
- Aucun secret dans ce dépôt. Les clés API se tapent dans la page de Free Claude Code
  et restent dans le volume du VPS (`/config/.fcc`).

## Installation sur Coolify
1. New Resource > Public Repository > ce dépôt, build pack **Docker Compose**.
2. Domaine du service `bureau` : `https://bureau.62-77-157-118.sslip.io:3000`
3. Variable `PASSWORD` : un mot de passe long (16 caractères ou plus). Le noter avant !
4. Deploy, puis ouvrir le lien.

## Première utilisation
1. Ouvrir le lien, se connecter (elproduktor + mot de passe).
2. Dans la page Free Claude Code : Providers, coller ses clés API, puis Apply.
3. Integrations > Claude Desktop > Connect. Fermer puis rouvrir l'appli Claude.

## Mettre à jour
Changer `FCC_VERSION` dans le Dockerfile pour Free Claude Code, puis Redeploy.
Un Redeploy récupère aussi la dernière version de l'appli Claude.
