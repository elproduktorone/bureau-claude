#!/bin/sh
# Démarre en root juste pour donner les dossiers à l'utilisateur 1000 (le même que le bureau), puis le lâche.
set -e
mkdir -p /data /projets
chown 1000:1000 /data /projets
exec setpriv --reuid=1000 --regid=1000 --init-groups env HOME=/data sh -c '
  git config --global user.name >/dev/null 2>&1 || git config --global user.name "elproduktor"
  git config --global user.email >/dev/null 2>&1 || git config --global user.email "elproduktor@users.noreply.github.com"
  git config --global init.defaultBranch main
  exec node /app/server.js'
