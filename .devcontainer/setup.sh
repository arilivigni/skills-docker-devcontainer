#!/usr/bin/env bash
# Mirrors Codespaces postCreateCommand. Safe to re-run.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f package.json ]; then
  npm install
fi

if [ -n "${GIT_USER_NAME:-}" ]; then git config --global user.name "$GIT_USER_NAME"; fi
if [ -n "${GIT_USER_EMAIL:-}" ]; then git config --global user.email "$GIT_USER_EMAIL"; fi

echo "Environment ready. Run 'gh auth login' (or set GH_TOKEN) to push to GitHub."
