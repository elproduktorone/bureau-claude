#!/bin/sh
set -e
export HOME=/data
L=/fcc-lien
umask 077
# Premier démarrage : reprendre les réglages déposés par le bureau (sans les afficher).
if [ ! -f /data/.fcc/.env ]; then
  for i in $(seq 1 120); do [ -f "$L/import/.fcc/.env" ] && break; sleep 1; done
  if [ -f "$L/import/.fcc/.env" ]; then
    cp -a "$L/import/.fcc" /data/
    rm -f /data/.fcc/server.owner.lock /data/.fcc/*.lock 2>/dev/null || true
    echo "[fcc] anciens réglages repris"
  fi
fi
rm -rf "$L/import"
if [ -f /data/.fcc/.env ]; then
  touch "$L/.imported"
  # Jeton d'accès : créé une fois, donné au bureau, jamais affiché.
  /opt/uv/tools/free-claude-code/bin/python -I /usr/local/lib/fcc/jeton.py /data/.fcc/.env "$L/desktop-token"
fi
# Page /admin : réservée à "localhost". Le bureau y accède par ce petit tunnel privé.
rm -f "$L/admin.sock"
socat UNIX-LISTEN:"$L/admin.sock",fork,mode=600 TCP:127.0.0.1:8082 &
export HOST=0.0.0.0 PORT=8082 FCC_OPEN_BROWSER=false
exec fcc-server
