# Bureau Claude (elproduktor)
# Un bureau Linux dans le navigateur, avec l'appli Claude officielle pour Linux
# et Free Claude Code (le relais vers NVIDIA, Groq, Gemini...).
# Aucun secret ici : le mot de passe se met dans Coolify, les clés API dans la page de Free Claude Code.
FROM linuxserver/webtop:ubuntu-xfce

ENV TITLE="Bureau Claude" \
    UV_TOOL_DIR=/opt/uv/tools \
    UV_TOOL_BIN_DIR=/usr/local/bin \
    UV_PYTHON_INSTALL_DIR=/opt/uv/python \
    UV_CACHE_DIR=/tmp/uv-cache

# Version de Free Claude Code (à monter pour mettre à jour)
# uv (outil Python) vient de son image officielle
COPY --from=astral/uv:latest /uv /uvx /usr/local/bin/

ARG FCC_VERSION=6.19.71
ARG FCC_PYTHON=3.14.10

RUN \
  echo "**** appli Claude officielle (dépôt apt d'Anthropic) ****" && \
  curl -fsSLo /usr/share/keyrings/claude-desktop-archive-keyring.asc https://downloads.claude.ai/claude-desktop/key.asc && \
  gpg --show-keys --with-colons /usr/share/keyrings/claude-desktop-archive-keyring.asc | grep -q 31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE && \
  echo "deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/claude-desktop-archive-keyring.asc] https://downloads.claude.ai/claude-desktop/apt/stable stable main" > /etc/apt/sources.list.d/claude-desktop.list && \
  apt-get update && \
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends claude-desktop gnome-keyring language-pack-fr && \
  echo "**** Free Claude Code ****" && \
  uv tool install --python "${FCC_PYTHON}" "free-claude-code==${FCC_VERSION}" && \
  chmod -R a+rX /opt/uv && \
  fcc-server --version && \
  echo "**** nettoyage ****" && \
  apt-get autoclean && \
  rm -rf /var/lib/apt/lists/* /var/tmp/* /tmp/*

COPY root/ /

RUN chmod +x /usr/local/bin/claude-bureau /etc/s6-overlay/s6-rc.d/svc-fcc/run && \
  for f in /usr/share/applications/com.anthropic.Claude.desktop /usr/share/applications/claude-desktop.desktop; do \
    [ -f "$f" ] && sed -i -E 's#^Exec=[^ ]+#Exec=/usr/local/bin/claude-bureau#' "$f"; \
  done; true
