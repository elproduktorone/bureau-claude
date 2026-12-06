# Claude VPS (elproduktor) : l'appli du téléphone qui pilote Claude Code sur le VPS.
# Claude Code passe par Free Claude Code (fcc:8082). Aucun secret ici.
FROM node:22-bookworm-slim

# Version de Claude Code (à monter pour mettre à jour)
ARG CLAUDE_CODE_VERSION=2.1.337

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates git python3 ripgrep procps tzdata curl && \
    npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && \
    npm cache clean --force && \
    claude --version && command -v setpriv && \
    mkdir -p /data /projets && \
    rm -rf /var/lib/apt/lists/* /tmp/*

WORKDIR /app
COPY server.js entrypoint.sh ./
COPY public ./public
RUN chmod +x /app/entrypoint.sh

ENV NODE_ENV=production PORT=8080 TZ=Europe/Brussels
EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
