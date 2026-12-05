# Free Claude Code (elproduktor) : le relais vers NVIDIA, Gemini, Kilo, LLM7, OpenRouter...
# Tourne seul dans son conteneur, sans adresse publique.
# Aucun secret ici : les clés restent dans le volume /data du VPS.
FROM ubuntu:24.04

ENV UV_TOOL_DIR=/opt/uv/tools \
    UV_TOOL_BIN_DIR=/usr/local/bin \
    UV_PYTHON_INSTALL_DIR=/opt/uv/python \
    UV_CACHE_DIR=/tmp/uv-cache \
    TZ=Europe/Brussels

COPY --from=astral/uv:latest /uv /uvx /usr/local/bin/

# Version de Free Claude Code (à monter pour mettre à jour)
ARG FCC_VERSION=6.19.71
ARG FCC_PYTHON=3.14.10

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates socat tzdata util-linux && \
    uv tool install --python "${FCC_PYTHON}" "free-claude-code==${FCC_VERSION}" && \
    chmod -R a+rX /opt/uv && \
    fcc-server --version && \
    command -v setpriv && \
    (userdel -r ubuntu 2>/dev/null || true) && groupadd -g 1000 fcc && useradd -u 1000 -g 1000 -d /data -M -s /usr/sbin/nologin fcc && \
    mkdir -p /data /fcc-lien && \
    rm -rf /var/lib/apt/lists/* /tmp/*

COPY entrypoint.sh demarrer-fcc.sh jeton.py /usr/local/lib/fcc/
RUN chmod +x /usr/local/lib/fcc/*.sh

EXPOSE 8082
ENTRYPOINT ["/usr/local/lib/fcc/entrypoint.sh"]
