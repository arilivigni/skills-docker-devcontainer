# Use Bash builtins until the exercise is off PATH, including for Node itself.
run_host_node() {
  local workspace="$1" search="${PATH-}:" bin safe=
  shift
  if [[ -d $workspace ]]; then
    workspace=$(CDPATH= cd -- "$workspace" && pwd -P)
  fi
  while [[ -n $search ]]; do
    bin=${search%%:*}
    search=${search#*:}
    [[ $bin == /* && $bin/ != "${workspace%/}/"* && -d $bin && -x $bin ]] || continue
    bin=$(cd -P -- "$bin" && pwd -P)
    [[ $bin != *:* && $bin != */node_modules/.bin && $bin/ != "${workspace%/}/"* ]] || continue
    safe=${safe:+$safe:}$bin
  done
  export PATH=$safe
  if [[ -z $safe ]] || ! command -v node >/dev/null 2>&1; then
    echo "Missing Node.js (20+) outside the exercise workspace. Install https://nodejs.org/ and retry." >&2
    return 1
  fi
  exec node "$@"
}
