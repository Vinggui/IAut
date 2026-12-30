# The official Claude Code program with the tools it needs to study a 3D scan.
FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl procps ripgrep socat tini unzip \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir numpy pillow scipy \
    && useradd --uid 10001 --create-home agent \
    && install -d -o agent -g agent /work /claude
COPY managed-settings.json /etc/claude-code/managed-settings.json
COPY bridge.py gate.py /opt/claude-agent/
USER agent
ARG CLAUDE_VERSION=2.1.358
RUN curl -fsSL https://claude.ai/install.sh | bash -s "$CLAUDE_VERSION"
ENV PATH=/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin CLAUDE_CONFIG_DIR=/claude \
    DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ENABLE_CLAUDEAI_MCP_SERVERS=false \
    PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "python"]
CMD ["/opt/claude-agent/bridge.py"]
