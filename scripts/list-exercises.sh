#!/bin/bash
set -euo pipefail

script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
source "${script%/*}/lib/host-node.sh"

run_host_node workspaces "${script%/*}/lib/discover.mjs" "$@"
