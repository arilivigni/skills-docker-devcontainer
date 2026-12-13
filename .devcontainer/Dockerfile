# Plain-Docker equivalent of devcontainer.json (used by run.sh).
# Same base image as skills/customize-your-github-copilot-experience; the
# Node and Python "features" are installed here because plain Docker ignores them.
FROM mcr.microsoft.com/devcontainers/base:jammy

RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl ca-certificates gnupg python3 python3-pip python3-venv \
    && curl -fsSL https://deb.nodesource.com/setup_lts.x | bash - \
    && apt-get install -y nodejs \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y gh \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspaces/exercise
