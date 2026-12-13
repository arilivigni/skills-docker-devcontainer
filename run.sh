#!/usr/bin/env bash
# Codespaces substitute: build the devcontainer image and open a shell in it.
# Usage: ./run.sh [image-name]
# Optional env: GH_TOKEN, GIT_USER_NAME, GIT_USER_EMAIL
set -euo pipefail

IMAGE="${1:-skills-exercise}"
cd "$(dirname "$0")"

docker build -t "$IMAGE" -f .devcontainer/Dockerfile .devcontainer

docker run --rm -it \
  -v "$(pwd)":/workspaces/exercise \
  -w /workspaces/exercise \
  -p 3000:3000 -p 5173:5173 -p 8080:8080 \
  -e GH_TOKEN -e GIT_USER_NAME -e GIT_USER_EMAIL \
  "$IMAGE" \
  bash -c "bash .devcontainer/setup.sh && exec bash"
