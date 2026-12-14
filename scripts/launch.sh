#!/usr/bin/env bash
set -euo pipefail

command -v node >/dev/null 2>&1 || {
  echo "Missing Node.js (20+). Install https://nodejs.org/ and retry." >&2
  exit 1
}
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/lib/launch.mjs" "$@"
