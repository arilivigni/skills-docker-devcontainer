#!/bin/bash -p
set -euo pipefail

script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
source "${script%/*}/lib/host-node.sh"

workspace=
previous=
for arg in "$@"; do
  if [[ $previous == --dir ]]; then workspace=$arg; fi
  previous=$arg
done
run_host_node "$workspace" "${script%/*}/lib/launch.mjs" "$@"
