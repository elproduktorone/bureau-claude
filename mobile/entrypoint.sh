#!/bin/sh
# Prépare les dossiers et les droits, puis lance le serveur.
# - Le serveur garde les secrets (il tourne en root, Claude ne peut pas lire sa mémoire).
# - Claude tourne sous « claude » (1001, groupe 1000) et ne voit que les projets.
# - Les projets appartiennent au groupe 1000 (le bureau) et restent modifiables par tous les deux.
set -e
# Aucun tunnel ne doit survivre (cloudflared, ngrok...).
pkill -f 'cloudflared|ngrok|localtunnel' 2>/dev/null || true
mkdir -p /data /projets /data/claude /data/git /data/conversations

# Passage depuis la première version (tout tournait sous 1000) : on garde les sessions de Claude.
if [ -d /data/.claude ] && [ ! -d /data/claude/.claude ]; then mv /data/.claude /data/claude/.claude; fi
if [ -f /data/.claude.json ] && [ ! -f /data/claude/.claude.json ]; then mv /data/.claude.json /data/claude/.claude.json; fi
rm -f /data/.gitconfig

chown root:root /data /data/conversations /data/.cle-session 2>/dev/null || true
chmod 711 /data
chmod 700 /data/conversations
[ -f /data/.cle-session ] && chmod 600 /data/.cle-session
# Mémoire de Claude VPS (carnet, compétences, outils) : dans son dossier permanent, gardée après chaque mise à jour.
mkdir -p /data/claude/memoire/sources /data/claude/memoire/archives /data/claude/.claude/skills /data/claude/outils/bin
[ -f /data/claude/memoire/lecons.md ] || printf '# Leçons de Claude VPS\n\nUne leçon par ligne, qui commence par « - ». Relu au début de chaque discussion.\n\n' > /data/claude/memoire/lecons.md
[ -f /data/claude/memoire/preferences.md ] || printf "# Préférences d'elproduktor\n\nUne préférence par ligne, qui commence par « - ». Relu au début de chaque discussion.\n\n" > /data/claude/memoire/preferences.md
chown -R 1001:1000 /data/claude
# Environnement Python à lui (pip install y range ses programmes). Recréé s'il manque ou s'il est cassé.
if ! /data/claude/outils/venv/bin/python -c 'import sys' 2>/dev/null; then
  rm -rf /data/claude/outils/venv
  setpriv --reuid=1001 --regid=1000 --clear-groups env HOME=/data/claude python3 -m venv /data/claude/outils/venv || echo "[mobile] venv impossible"
fi
chown -R 1000:1000 /data/git

# Projets : groupe 1000, modifiables par le groupe, nouveaux fichiers dans le même groupe.
chown 1000:1000 /projets
chmod 2775 /projets
chgrp -R 1000 /projets 2>/dev/null || true
chmod -R g+rwX /projets 2>/dev/null || true
find /projets -type d -exec chmod g+s {} + 2>/dev/null || true

# Réglages git : l'identité elproduktor, et les dossiers partagés acceptés.
for H in /data/claude /data/git; do
  cat > "$H/.gitconfig" <<'G'
[user]
	name = elproduktor
	email = elproduktor@users.noreply.github.com
[init]
	defaultBranch = main
[safe]
	directory = *
[core]
	sharedRepository = group
G
done
chown 1001:1000 /data/claude/.gitconfig
chown 1000:1000 /data/git/.gitconfig

# Le gardien lance l'appli, la surveille et gère ses mises à jour (avec sauvegarde).
mkdir -p /data/app && chown root:root /data/app && chmod 755 /data/app
exec node /usr/local/lib/claude-vps/gardien.js
