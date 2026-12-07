# Claude VPS (elproduktor) : l'appli du téléphone qui pilote Claude Code sur le VPS.
# Claude Code passe par Free Claude Code (fcc:8082). Aucun secret ici.
FROM node:22-bookworm-slim

# Version de Claude Code (à monter pour mettre à jour)
ARG CLAUDE_CODE_VERSION=2.1.337

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates git python3 ripgrep procps tzdata curl \
      chromium fonts-dejavu-core fonts-noto-color-emoji && \
    npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && \
    npm cache clean --force && \
    claude --version && command -v setpriv && command -v chromium && \
    useradd -u 1001 -g 1000 -M -d /data/claude -s /bin/bash claude && \
    mkdir -p /data /projets && \
    rm -rf /var/lib/apt/lists/* /tmp/*

WORKDIR /app
COPY server.js entrypoint.sh ./
COPY public ./public
COPY bin/ /usr/local/bin/
# Le gardien est hors de /app : Claude VPS ne peut pas le modifier.
COPY gardien/gardien.js gardien/CLAUDE.md /usr/local/lib/claude-vps/
RUN chmod +x /app/entrypoint.sh /usr/local/bin/apercu-lancer /usr/local/bin/apercu-arreter /usr/local/bin/capture /usr/local/bin/mise-a-jour-moi /usr/local/bin/revenir-version-precedente /usr/local/bin/fournisseurs-ia

ENV NODE_ENV=production PORT=8080 TZ=Europe/Brussels
EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
