#!/bin/sh
# Démarre en root juste pour donner les dossiers à l'utilisateur fcc, puis le lâche.
set -e
mkdir -p /data /fcc-lien
chown 1000:1000 /data /fcc-lien
exec setpriv --reuid=1000 --regid=1000 --init-groups /usr/local/lib/fcc/demarrer-fcc.sh
