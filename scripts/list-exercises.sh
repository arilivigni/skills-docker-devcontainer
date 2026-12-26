#!/bin/bash -p
set -euo pipefail

script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
source "${script%/*}/lib/host-node.sh"

run_host_node '' "${script%/*}/lib/discover.mjs" "$@"
