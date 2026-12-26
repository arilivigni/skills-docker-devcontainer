#!/bin/bash
set -euo pipefail

script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
source "${script%/*}/lib/host-node.sh"

# Exclude the whole default workspace tree until Node resolves the repository.
workspace=workspaces
previous=
for arg in "$@"; do
  if [[ $previous == --dir ]]; then workspace=$arg; fi
  previous=$arg
done
run_host_node "$workspace" "${script%/*}/lib/launch.mjs" "$@"
