#!/usr/bin/env bash
# Spin up a Codespace-like environment for a GitHub Skills exercise, using the
# exercise repo's own .devcontainer (image, features, lifecycle scripts).
#
# Usage: scripts/launch.sh <exercise> [--dir <path>] [--no-shell]
#   <exercise>  name of a skills/* template (e.g. build-applications-w-copilot-agent-mode)
#               or owner/repo for the learner's copy created from the template
#
# Requires: git, docker, node/npx (uses @devcontainers/cli). gh is used if installed.
set -euo pipefail

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-1}"; }

EXERCISE=""; DIR=""; SHELL_AFTER=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --no-shell) SHELL_AFTER=0; shift ;;
    -h|--help) usage 0 ;;
    *) EXERCISE="$1"; shift ;;
  esac
done
[ -n "$EXERCISE" ] || usage

case "$EXERCISE" in
  */*) SLUG="$EXERCISE" ;;
  *)   SLUG="skills/$EXERCISE" ;;
esac
NAME="${SLUG#*/}"
DIR="${DIR:-$(pwd)/exercises/$NAME}"

for tool in git docker npx; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done

if [ ! -d "$DIR/.git" ]; then
  mkdir -p "$(dirname "$DIR")"
  if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
    gh repo clone "$SLUG" "$DIR"
  else
    git clone "https://github.com/$SLUG.git" "$DIR"
  fi
fi

CONFIG="$DIR/.devcontainer/devcontainer.json"
[ -f "$CONFIG" ] || [ -f "$DIR/.devcontainer.json" ] || {
  echo "$SLUG has no devcontainer config; nothing to launch." >&2; exit 1; }

# Forward the GitHub token so gh/git work inside the container, like Codespaces.
ENV_ARGS=()
if [ -z "${GH_TOKEN:-}" ] && command -v gh >/dev/null; then
  GH_TOKEN="$(gh auth token 2>/dev/null || true)"
fi
[ -n "${GH_TOKEN:-}" ] && ENV_ARGS+=(--remote-env "GH_TOKEN=$GH_TOKEN")

DC=(npx --yes @devcontainers/cli)
# "up" builds the image, applies features and runs onCreate/postCreate/postStart.
"${DC[@]}" up --workspace-folder "$DIR" ${ENV_ARGS[@]+"${ENV_ARGS[@]}"}

echo
echo "Exercise ready in $DIR"
if [ "$SHELL_AFTER" = 1 ]; then
  exec "${DC[@]}" exec --workspace-folder "$DIR" ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} bash
fi
echo "Shell:  npx @devcontainers/cli exec --workspace-folder $DIR bash"
