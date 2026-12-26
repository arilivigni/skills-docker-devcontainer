#!/bin/bash
set -euo pipefail

# Bootstrap Node with Bash builtins only. Until Node resolves the exact
# repository, exclude the default workspace tree or the supplied --dir.
workspace=workspaces
previous=
for arg in "$@"; do
  if [[ $previous == --dir ]]; then workspace=$arg; fi
  previous=$arg
done
if [[ -d $workspace ]]; then
  workspace=$(CDPATH= cd -- "$workspace" && pwd -P)
fi
script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
search=${PATH-}:
while [[ -n $search ]]; do
  bin=${search%%:*}
  search=${search#*:}
  [[ $bin == /* && -f $bin/node && -x $bin/node ]] || continue
  bin=$(cd -P -- "$bin" && pwd -P)
  [[ $bin/ != "$workspace/"* ]] || continue
  exec "$bin/node" "${script%/*}/lib/launch.mjs" "$@"
done
echo "Missing Node.js (20+) outside the exercise workspace. Install https://nodejs.org/ and retry." >&2
exit 1
