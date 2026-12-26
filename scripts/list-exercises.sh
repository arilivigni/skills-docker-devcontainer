#!/bin/bash
set -euo pipefail

script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
source "${script%/*}/lib/host-node.sh"

# Discovery has no --dir. Find the enclosing clone without running Git.
workspace=$(pwd -P)
while [[ -n $workspace && ! -e $workspace/.git ]]; do
  workspace=${workspace%/*}
done
run_host_node "${workspace:-workspaces}" "${script%/*}/lib/discover.mjs" "$@"
